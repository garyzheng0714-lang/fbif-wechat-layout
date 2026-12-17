package main

import (
	"context"
	"fmt"
	"sync"
)

type fakeReviewCards struct {
	mu         sync.Mutex
	chat       string // 空就是 oc_flash_test
	sent       []map[string]any
	updated    []map[string]any
	updatedIDs []string
}

func (c *fakeReviewCards) ChatID() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.chat == "" {
		return "oc_flash_test"
	}
	return c.chat
}
func (c *fakeReviewCards) Send(_ context.Context, card map[string]any) (string, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.sent = append(c.sent, card)
	return fmt.Sprintf("om_flash_card_%d", len(c.sent)), nil
}
func (c *fakeReviewCards) sentCount() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return len(c.sent)
}
func (c *fakeReviewCards) Update(_ context.Context, id string, card map[string]any) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.updated = append(c.updated, card)
	c.updatedIDs = append(c.updatedIDs, id)
	return nil
}
