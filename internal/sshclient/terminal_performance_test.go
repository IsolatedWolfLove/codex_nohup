package sshclient

import (
	"bytes"
	"encoding/base64"
	"fmt"
	"sync"
	"testing"
	"testing/synctest"
	"time"
)

// Stall one parser while the other 19 drain replay and live output. The fake
// clock keeps the watchdog from masking a missing credit or a blocked writer.
func TestTerminalStressTwentyTabs(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		const replay = 3 * outputWindow
		const total = replay + 3*outputWindow
		type tab struct {
			term   *terminal
			data   []byte
			events []TerminalEvent
		}
		c := New(nil, nil, nil, nil, nil)
		var tabs [20]tab
		for i := range tabs {
			tab := &tabs[i]
			id := fmt.Sprint(i)
			tab.term = &terminal{id: id, retainHistory: true, coalesce: emitCoalesceWait, emit: func(e TerminalEvent) {
				tab.events = append(tab.events, e)
			}}
			c.terminals[id] = tab.term
			tab.data = bytes.Repeat([]byte{byte(i), '\r', '\n'}, total/3)
			for pos := 0; pos < total; pos += emitBatchLimit {
				tab.data[pos+1] = byte(pos / emitBatchLimit)
			}
			_, _ = tab.term.Write(tab.data[:replay])
			c.ReadyTerminalView(id, "view")
			go func() {
				const chunk = 32 << 10
				for pos := replay; pos < total; pos += chunk {
					_, _ = tab.term.Write(tab.data[pos : pos+chunk])
				}
				tab.term.finish(nil)
			}()
		}
		synctest.Wait()
		time.Sleep(300 * time.Millisecond)
		// Consume exactly one credit window per round. Inspect events only
		// after all the producers are quiescent.
		drain := func(group []tab) {
			for start := 0; start < total; start += outputWindow {
				synctest.Wait()
				for i := range group {
					tab := &group[i]
					id := tab.term.id
					pos := start
					for _, e := range tab.events {
						data, err := base64.StdEncoding.DecodeString(e.Data)
						end := pos + len(data)
						if err != nil || e.TerminalID != id || e.View != "view" || e.Type != "data" ||
							end > start+outputWindow || e.Through != uint64(end) ||
							e.Replay != (pos < replay) || e.MoreReplay != (end < replay) ||
							!bytes.Equal(data, tab.data[pos:end]) {
							t.Fatalf("incorrect packet for tab %s at byte %d", id, pos)
						}
						pos = end
					}
					if pos != start+outputWindow {
						t.Fatalf("tab %s stalled at %d, expected %d", id, pos, start+outputWindow)
					}
					tab.events = nil
					c.AckTerminal(id, "view", uint64(pos))
				}
			}
			synctest.Wait()
			for _, tab := range group {
				if len(tab.events) != 1 || tab.events[0].Type != "exit" || tab.events[0].TerminalID != tab.term.id {
					t.Fatalf("expected one exit after final credit for tab %s", tab.term.id)
				}
			}
		}
		drain(tabs[1:])
		drain(tabs[:1])
	})
}

// Each iteration delivers 2 MiB per tab. Reuse the histories to measure
// steady-state encoding, history maintenance and credit handling.
func BenchmarkTerminalOutput(b *testing.B) {
	for _, n := range []int{1, 20} {
		for _, mode := range []string{"live", "replay"} {
			b.Run(fmt.Sprintf("%s/%d-tabs", mode, n), func(b *testing.B) {
				c := New(nil, nil, nil, nil, nil)
				line := []byte("step 42\r\n")
				payload := bytes.Repeat(line, maxHistory/len(line)+1)[:maxHistory]
				tabs := make([]*terminal, n)
				events := make([]int, n)
				replay := func(id string) {
					c.ReadyTerminalView(id, "view")
					for through := emitBatchLimit; through <= maxHistory; through += emitBatchLimit {
						c.AckTerminal(id, "view", uint64(through))
					}
				}
				for i := range tabs {
					id := fmt.Sprint(i)
					tab := &terminal{id: id, retainHistory: true, emit: func(TerminalEvent) { events[i]++ }}
					tabs[i], c.terminals[id] = tab, tab
					_, _ = tab.Write(payload)
					if mode == "live" {
						replay(id)
						events[i] = 0
					}
				}
				through := uint64(maxHistory)
				b.SetBytes(int64(n * maxHistory))
				b.ReportAllocs()
				for b.Loop() {
					var group sync.WaitGroup
					for _, tab := range tabs {
						group.Go(func() {
							if mode == "replay" {
								replay(tab.id)
								c.SuspendTerminalView(tab.id)
								return
							}
							const chunk = 32 << 10
							for end := chunk; end <= maxHistory; end += chunk {
								_, _ = tab.Write(payload[end-chunk : end])
								if end%(64<<10) == 0 {
									c.AckTerminal(tab.id, "view", through+uint64(end))
								}
							}
						})
					}
					group.Wait()
					through += maxHistory
				}
				count := 0
				for _, e := range events {
					count += e
				}
				b.ReportMetric(float64(count)/float64(b.N), "events/op")
			})
		}
	}
}
