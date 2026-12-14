// Package history keeps a contiguous tail for terminal replay. The caller
// serializes writes and consumes the view before appending again.
package history

const (
	Limit = 2 << 20
	slack = 256 << 10
)

// Window stores the full allocation so that a sliding view can be compacted
// in place. Short-lived terminals only pay for the bytes they actually use.
type Window struct {
	base []byte
}

func (w *Window) Append(view, p []byte) []byte {
	if len(p) <= Limit-len(view) && len(view)+len(p) <= Limit*3/4 {
		return append(view, p...)
	}
	if w.base == nil {
		w.base = make([]byte, Limit+slack)
	} else if len(p) <= cap(view)-len(view) {
		view = append(view, p...)
		return view[max(0, len(view)-Limit):]
	}
	if len(p) >= Limit {
		copy(w.base, p[len(p)-Limit:])
		return w.base[:Limit]
	}
	keep := min(len(view), Limit-len(p))
	copy(w.base, view[len(view)-keep:])
	copy(w.base[keep:], p)
	return w.base[:keep+len(p)]
}
