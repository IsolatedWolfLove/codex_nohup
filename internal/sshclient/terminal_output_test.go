package sshclient

import (
	"bytes"
	"encoding/base64"
	"testing"
	"testing/synctest"
	"time"
)

func outputFixture() (*Client, *terminal, chan TerminalEvent) {
	events := make(chan TerminalEvent, 100)
	c := New(func(e TerminalEvent) { events <- e }, nil, nil, nil, nil)
	t := &terminal{id: "tab", emit: c.emit, retainHistory: true}
	c.terminals[t.id] = t
	return c, t, events
}

func nextOutput(t *testing.T, events <-chan TerminalEvent) TerminalEvent {
	t.Helper()
	select {
	case e := <-events:
		return e
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for output")
	}
	return TerminalEvent{}
}

func TestTerminalCreditsPreserveReplayLiveAndExit(t *testing.T) {
	c, term, events := outputFixture()
	history := bytes.Repeat([]byte("复🙂\x1b]52;x;z\a"), 50000)
	live := bytes.Repeat([]byte("new 🙂"), 80000)
	_, _ = term.Write(history)
	c.ReadyTerminalView(term.id, "v1")
	c.ReadyTerminalView(term.id, "v1")
	finished := make(chan struct{})
	go func() {
		defer close(finished)
		_, _ = term.Write(live)
		term.finish(nil)
	}()
	var got []byte
	var ack uint64
	for {
		event := nextOutput(t, events)
		if event.Type == "exit" {
			break
		}
		if event.View != "v1" || event.Type != "data" || event.Through-ack > outputWindow {
			t.Fatalf("invalid output at %d", event.Through)
		}
		data, err := base64.StdEncoding.DecodeString(event.Data)
		if err != nil || event.Through != uint64(len(got)+len(data)) {
			t.Fatalf("gap at %d", event.Through)
		}
		if event.Replay != (len(got) < len(history)) || event.MoreReplay != (event.Through < uint64(len(history))) {
			t.Fatalf("incorrect replay flags at %d", event.Through)
		}
		got = append(got, data...)
		ack = event.Through
		c.AckTerminal(term.id, "v1", ack)
	}
	<-finished
	if !bytes.Equal(got, append(history, live...)) || len(events) != 0 {
		t.Fatal("incorrect stream or duplicate exit")
	}
}

func TestTerminalHandoffReleasesBlockedProducer(t *testing.T) {
	c, term, events := outputFixture()
	c.ReadyTerminalView(term.id, "old")
	data := bytes.Repeat([]byte{'x'}, outputWindow+1)
	done := make(chan struct{})
	go func() { _, _ = term.Write(data); close(done) }()
	for nextOutput(t, events).Through < outputWindow {
	}
	c.AckTerminal(term.id, "wrong", outputWindow)
	c.AckTerminal(term.id, "old", outputWindow+1)
	select {
	case <-done:
		t.Fatal("invalid acknowledgement advanced the view")
	case <-time.After(15 * time.Millisecond):
	}
	c.SuspendTerminalView(term.id)
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("handoff blocked")
	}
	c.ReadyTerminalView(term.id, "new")
	for {
		event := nextOutput(t, events)
		if !event.Replay || event.View != "new" {
			t.Fatal("expected new replay")
		}
		if event.Through == outputWindow {
			break
		}
	}
	c.AckTerminal(term.id, "old", outputWindow)
	if len(events) != 0 {
		t.Fatal("old window released credit")
	}
	c.AckTerminal(term.id, "new", outputWindow)
	last := nextOutput(t, events)
	if last.MoreReplay || !last.Replay || last.Through != uint64(len(data)) {
		t.Fatal("lost final byte during handoff")
	}
	c.AckTerminal(term.id, "new", last.Through)
}

func TestTerminalCreditWatchdog(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		c, term, events := outputFixture()
		c.ReadyTerminalView(term.id, "v")
		done := make(chan struct{})
		go func() {
			defer close(done)
			_, _ = term.Write(make([]byte, 2*outputWindow+1))
			term.finish(nil)
		}()
		synctest.Wait()
		for _, through := range []uint64{outputWindow, 2 * outputWindow} {
			var last uint64
			for len(events) > 0 {
				last = (<-events).Through
			}
			if last != through {
				t.Fatalf("producer advanced by more than one window: %d, want %d", last, through)
			}
			time.Sleep(outputTimeout)
			synctest.Wait()
		}
		<-done
		final := nextOutput(t, events)
		if !term.ended || final.Through != 2*outputWindow+1 || len(events) != 0 {
			t.Fatal("lost the last output or exited before it was parsed")
		}
		c.AckTerminal(term.id, "v", final.Through)
		if nextOutput(t, events).Type != "exit" {
			t.Fatal("did not exit after final acknowledgement")
		}
	})
}

func TestAdaptiveTerminalBatches(t *testing.T) {
	c, term, events := outputFixture()
	c.ReadyTerminalView(term.id, "v")
	for _, size := range []int{1, 6000, 32 << 10, 128 << 10} {
		data := bytes.Repeat([]byte{42}, size)
		_, _ = term.Write(data)
		var got []byte
		count := 0
		for len(got) < size {
			event := nextOutput(t, events)
			payload, _ := base64.StdEncoding.DecodeString(event.Data)
			if len(payload) > inlinePayload && size == 6000 {
				t.Fatal("moderate burst wasn't split")
			}
			got = append(got, payload...)
			c.AckTerminal(term.id, "v", event.Through)
			count++
		}
		if !bytes.Equal(data, got) || (size != 6000 && count != 1) {
			t.Fatalf("bad batching for %d", size)
		}
	}
}
