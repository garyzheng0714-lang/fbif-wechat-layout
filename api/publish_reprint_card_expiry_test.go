package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"testing"

	"fbif-wechat-layout/api/internal/feishu"
)

func TestReprintExpiredCardAcrossAttempts(t *testing.T) {
	for _, expired := range []string{"ops", "receipt"} {
		for _, recoverOnLast := range []bool{true, false} {
			t.Run(fmt.Sprintf("%s/recover=%t", expired, recoverOnLast), func(t *testing.T) {
				var job publishJob
				job.NotificationSeq = 217
				calls := map[string]int{}
				for n := 1; n <= publishNotificationMaxAttempts; n++ {
					ctx, seen := withReprintCardExpiry(context.Background(), job)
					send := func(route string) error {
						return updateReprintCardTarget(ctx, job.NotificationSeq, route, route+"-id", func() error {
							calls[route]++
							if route == expired {
								if n == publishNotificationMaxAttempts {
									return errors.New("expired card network failure")
								}
								return fmt.Errorf("230031: %w", feishu.ErrMessageExpired)
							}
							if n == publishNotificationMaxAttempts && recoverOnLast {
								return nil
							}
							return context.DeadlineExceeded
						})
					}
					err := joinReprintCardErrors(send("ops"), send("receipt"))
					want := publishNotificationStatePending
					if n == publishNotificationMaxAttempts {
						want = publishNotificationStateDeadLetter
						if recoverOnLast {
							want = publishNotificationStateExpired
						}
					}
					if got := cardDeliveryState(err, n); got != want {
						t.Fatalf("attempt %d: got %q (%v), want %q", n, got, err, want)
					}
					if want != publishNotificationStateExpired && (!errors.Is(err, context.DeadlineExceeded) || errors.Is(err, feishu.ErrMessageExpired)) {
						t.Fatalf("attempt %d: lost retry cause: %v", n, err)
					}
					job.NotificationExpiredCards = seen
					raw, err := json.Marshal(job.publishJobNotification)
					if err != nil {
						t.Fatal(err)
					}
					job = publishJob{}
					if err := json.Unmarshal(raw, &job.publishJobNotification); err != nil {
						t.Fatal(err)
					}
				}
				if calls[expired] != 1 || calls["ops"]+calls["receipt"] != 1+publishNotificationMaxAttempts {
					t.Fatalf("calls: %v", calls)
				}
			})
		}
	}
}

func TestReprintExpiredCardScope(t *testing.T) {
	var job publishJob
	job.NotificationSeq = 5
	ctx, seen := withReprintCardExpiry(context.Background(), job)
	expire := func() error { return feishu.ErrMessageExpired }
	if err := updateReprintCardTarget(ctx, 5, "ops", "a", expire); !errors.Is(err, feishu.ErrMessageExpired) {
		t.Fatal(err)
	}
	job.NotificationExpiredCards = seen
	ctx, _ = withReprintCardExpiry(context.Background(), job)
	if err := updateReprintCardTarget(ctx, 5, "ops", "a", func() error {
		t.Fatal("called an expired ID")
		return nil
	}); !errors.Is(err, feishu.ErrMessageExpired) {
		t.Fatal(err)
	}
	success := func() error { return nil }
	for _, target := range []struct{ route, id string }{{"ops", "b"}, {"receipt", "a"}, {"receipt", ""}} {
		if err := updateReprintCardTarget(ctx, 5, target.route, target.id, success); err != nil {
			t.Fatalf("blocked %v: %v", target, err)
		}
	}
	// 锁内重读可能已经换序号。旧认领记录不能挡住新消息。
	if err := updateReprintCardTarget(ctx, 6, "ops", "a", success); err != nil {
		t.Fatal(err)
	}
	job.NotificationSeq++
	ctx, _ = withReprintCardExpiry(context.Background(), job)
	if err := updateReprintCardTarget(ctx, 6, "ops", "a", success); err != nil {
		t.Fatal(err)
	}
}
