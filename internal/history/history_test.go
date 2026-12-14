package history

import (
	"bytes"
	"math/rand/v2"
	"testing"
)

func TestWindowTail(t *testing.T) {
	r := rand.New(rand.NewPCG(45, 72))
	var w Window
	var view, stream []byte
	for i := 0; i < 256; i++ {
		size := r.IntN(65536)
		switch i {
		case 92:
			size = Limit
		case 135:
			size = Limit + 23
		case 150:
			size = 0
		}
		chunk := make([]byte, size)
		for j := range chunk {
			chunk[j] = byte(r.Uint32())
		}
		stream = append(stream, chunk...)
		view = w.Append(view, chunk)
		clear(chunk)
		if !bytes.Equal(view, stream[max(0, len(stream)-Limit):]) {
			t.Fatalf("incorrect tail at chunk %d", i)
		}
	}
	if len(w.base) > Limit+slack {
		t.Fatal("window exceeded its budget")
	}
}

func BenchmarkWindowFull(b *testing.B) {
	var w Window
	view := w.Append(nil, make([]byte, Limit))
	chunk := make([]byte, 4096)
	b.SetBytes(int64(len(chunk)))
	b.ReportAllocs()
	for b.Loop() {
		view = w.Append(view, chunk)
	}
}
