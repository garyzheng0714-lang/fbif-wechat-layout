package main

import (
	"errors"
	"fmt"
	"strings"
	"testing"

	"fbif-wechat-layout/api/internal/feishu"
)

func TestReprintCardRetryWithOneExpiredTarget(t *testing.T) {
	expired := fmt.Errorf("update 230031: %w", feishu.ErrMessageExpired)
	transient := errors.New("temporary delivery failure")
	wrapped := fmt.Errorf("update: %w", transient)

	check := func(t *testing.T, opsErr, receiptErr error) {
		t.Helper()
		err := joinReprintCardErrors(opsErr, receiptErr)
		if !errors.Is(err, transient) || errors.Is(err, feishu.ErrMessageExpired) {
			t.Fatalf("mixed delivery must keep only the retryable cause, got %v", err)
		}
		if strings.Contains(err.Error(), "230031") {
			t.Errorf("expired code leaked into the retry error %q", err)
		}
		if got := cardDeliveryState(err, 1); got != publishNotificationStatePending {
			t.Errorf("first attempt got %q, want pending", got)
		}
		if got := cardDeliveryState(err, publishNotificationMaxAttempts); got != publishNotificationStateDeadLetter {
			t.Errorf("last attempt got %q, want dead_letter", got)
		}
	}
	t.Run("ops expired", func(t *testing.T) { check(t, expired, wrapped) })
	t.Run("receipt expired", func(t *testing.T) { check(t, wrapped, expired) })
}

func TestReprintCardDeliveryWithoutMixedFailure(t *testing.T) {
	expired := feishu.ErrMessageExpired
	retry := errors.New("temporary delivery failure")
	check := func(opsErr, receiptErr error, want string) {
		t.Helper()
		if got := cardDeliveryState(joinReprintCardErrors(opsErr, receiptErr), 1); got != want {
			t.Errorf("ops=%v receipt=%v got %q, want %q", opsErr, receiptErr, got, want)
		}
	}
	check(nil, nil, "")
	check(expired, nil, publishNotificationStateExpired)
	check(nil, expired, publishNotificationStateExpired)
	check(expired, expired, publishNotificationStateExpired)
	check(retry, nil, publishNotificationStatePending)
	other := errors.New("temporary receipt failure")
	if err := joinReprintCardErrors(retry, other); !errors.Is(err, retry) || !errors.Is(err, other) {
		t.Errorf("lost one of two ordinary failures, got %v", err)
	}
}
