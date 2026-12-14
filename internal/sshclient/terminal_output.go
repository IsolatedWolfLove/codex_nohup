package sshclient

import (
	"encoding/base64"
	"sync"
	"time"

	"nohop-codex/internal/history"
)

const (
	outputWindow = 256 << 10
	// Keep moderate bursts inline on bridges with small event envelopes.
	// Bigger bursts use a single resource instead of dozens of tiny events.
	inlinePayload = 5 << 10
	outputTimeout = 5 * time.Second
)

// A new native window negotiates its own cumulative byte stream. Credits
// returned by the previous WebView must never advance the new window.
type outputFlow struct {
	view         string
	sent, parsed uint64
	replay       []byte
	changed      *sync.Cond
	watchdog     *time.Timer
	endSent      bool
}

func (t *terminal) sendDataLocked(data []byte, replay, more bool) {
	for len(data) > 0 {
		n := min(len(data), emitBatchLimit)
		if t.flow != nil && n <= 3*inlinePayload {
			n = min(n, inlinePayload)
		}
		event := TerminalEvent{Type: "data", TerminalID: t.id, Data: base64.StdEncoding.EncodeToString(data[:n]), Replay: replay}
		if flow := t.flow; flow != nil {
			flow.sent += uint64(n)
			event.View, event.Through = flow.view, flow.sent
			event.MoreReplay = replay && (more || n < len(data))
		}
		t.emit(event)
		data = data[n:]
	}
}

func (t *terminal) stopFlowLocked() {
	if f := t.flow; f != nil {
		if f.watchdog != nil {
			f.watchdog.Stop()
		}
		t.flow = nil
		f.changed.Broadcast()
	}
}

// Only arm a watchdog when a producer or exit is actually blocked. A lost
// bridge acknowledgement can release at most one window per timeout.
func (t *terminal) watchFlowLocked() {
	f := t.flow
	if f.watchdog != nil {
		return
	}
	through := f.sent
	f.watchdog = time.AfterFunc(outputTimeout, func() {
		t.mu.Lock()
		defer t.mu.Unlock()
		if t.flow == f {
			t.ackLocked(through)
		}
	})
}

func (t *terminal) fillReplayLocked() {
	f := t.flow
	space := outputWindow - int(f.sent-f.parsed)
	n := min(space, len(f.replay))
	if n > 0 {
		t.sendDataLocked(f.replay[:n], true, n < len(f.replay))
		f.replay = f.replay[n:]
	}
	if len(f.replay) == 0 {
		f.replay = nil
	}
	if len(f.replay) > 0 || (t.ended && f.sent > f.parsed) {
		t.watchFlowLocked()
	} else if t.ended && !f.endSent {
		f.endSent = true
		t.emitEnd()
	}
}

func (t *terminal) ackLocked(through uint64) {
	f := t.flow
	if through <= f.parsed || through > f.sent {
		return
	}
	if f.watchdog != nil {
		f.watchdog.Stop()
		f.watchdog = nil
	}
	f.parsed = through
	t.fillReplayLocked()
	f.changed.Broadcast()
}

func (c *Client) AckTerminal(id, view string, through uint64) {
	if t := c.getTerminal(id); t != nil {
		t.mu.Lock()
		defer t.mu.Unlock()
		if t.flow != nil && t.flow.view == view {
			t.ackLocked(through)
		}
	}
}

func (c *Client) ReadyTerminalView(id, view string) {
	if view == "" || len(view) > 64 {
		return
	}
	if t := c.getTerminal(id); t != nil {
		t.readyView(view)
	}
}

func (t *terminal) markReady() { t.readyView("") }

func (t *terminal) readyView(view string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.closed || (t.ready && (view == "" || (t.flow != nil && t.flow.view == view))) {
		return
	}
	t.suspendLocked()
	t.ready = true
	if view != "" {
		t.flow = &outputFlow{view: view, changed: sync.NewCond(&t.mu), replay: t.buffer}
		t.fillReplayLocked()
	} else {
		// Preserve the single replay event for existing non-credit clients.
		if len(t.buffer) > 0 {
			t.emit(TerminalEvent{Type: "data", TerminalID: t.id, Data: base64.StdEncoding.EncodeToString(t.buffer), Replay: true})
		}
		if t.ended {
			t.emitEnd()
		}
	}
	if !t.retainHistory {
		t.buffer = nil
		t.history = history.Window{}
	}
}

func (t *terminal) suspendLocked() {
	if t.flushTimer != nil {
		t.flushTimer.Stop()
		t.flushTimer = nil
	}
	t.flushScheduled = false
	t.pending = nil
	t.ready = false
	t.stopFlowLocked()
}

// Serialize stdout/stderr even while waiting for the WebView. Cond.Wait
// releases t.mu so resize, handoff, acknowledge and close can still proceed.
func (t *terminal) Write(p []byte) (int, error) {
	t.outputMu.Lock()
	defer t.outputMu.Unlock()
	t.mu.Lock()
	defer t.mu.Unlock()
	total := len(p)
	for len(p) > 0 && !t.closed && !t.ended {
		n := len(p)
		if f := t.flow; f != nil {
			space := outputWindow - int(f.sent-f.parsed) - len(t.pending)
			if len(f.replay) > 0 || space == 0 {
				t.flushLocked()
				t.watchFlowLocked()
				f.changed.Wait()
				continue
			}
			n = min(n, space, emitBatchLimit-len(t.pending))
		}
		data := p[:n]
		p = p[n:]
		if !t.ready || t.retainHistory {
			t.buffer = t.history.Append(t.buffer, data)
		}
		if !t.ready {
			continue
		}
		if t.coalesce <= 0 {
			t.sendDataLocked(data, false, false)
			continue
		}
		idle := len(t.pending) == 0 && time.Since(t.lastEmit) >= t.coalesce
		if idle {
			t.sendDataLocked(data, false, false)
			t.lastEmit = time.Now()
			continue
		}
		t.pending = append(t.pending, data...)
		if len(t.pending) >= emitBatchLimit {
			t.flushLocked()
		} else if !t.flushScheduled {
			t.flushScheduled = true
			t.flushTimer = time.AfterFunc(t.coalesce, t.flushPending)
		}
	}
	return total, nil
}
