package store_test

import (
	"testing"

	"voxelhub/internal/store"
	"voxelhub/internal/store/storetest"
)

func TestMemoryConformance(t *testing.T) {
	storetest.Run(t, func(t *testing.T) store.Store { return store.NewMemory() })
}

func TestMemoryRequests(t *testing.T) {
	storetest.RunRequests(t, store.NewMemory())
}
