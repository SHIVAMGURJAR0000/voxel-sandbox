package limit

import (
	"testing"
	"time"
)

func TestBurstThenRefill(t *testing.T) {
	now := time.Unix(1000, 0)
	l := New(60, 3) // 1 per second, burst 3
	l.now = func() time.Time { return now }

	for i := 0; i < 3; i++ {
		if ok, _ := l.Allow("a"); !ok {
			t.Fatalf("burst call %d refused", i)
		}
	}
	ok, retry := l.Allow("a")
	if ok || retry <= 0 || retry > time.Second {
		t.Fatalf("4th call: ok=%v retry=%v", ok, retry)
	}
	if ok, _ := l.Allow("b"); !ok {
		t.Fatal("keys must be independent")
	}
	now = now.Add(1500 * time.Millisecond)
	if ok, _ := l.Allow("a"); !ok {
		t.Fatal("token should have refilled")
	}
	if ok, _ := l.Allow("a"); ok {
		t.Fatal("only one token should have refilled")
	}
}

func TestIdleBucketsAreSwept(t *testing.T) {
	now := time.Unix(1000, 0)
	l := New(60, 2)
	l.now = func() time.Time { return now }
	l.Allow("x")
	now = now.Add(5 * time.Minute)
	l.Allow("y") // triggers the sweep
	if _, ok := l.buckets["x"]; ok {
		t.Fatal("idle bucket should be gone")
	}
}
