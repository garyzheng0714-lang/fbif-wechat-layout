package main

// line_backoff.go — 各项任务没成以后隔多久再试，退避的数字只在这一张表。

import (
	"time"

	"fbif-wechat-layout/api/internal/jobline"
)

// lineBackoff 各线没成以后隔多久再试，一行一条线。
var lineBackoff = struct{ flash, contrib, spotcheck, homeBanner, reviewExpiry, reviewTable jobline.Backoff }{
	flash:        jobline.Backoff{time.Minute, 5 * time.Minute, 15 * time.Minute, 30 * time.Minute},
	contrib:      jobline.Backoff{time.Minute, 5 * time.Minute, 15 * time.Minute, 30 * time.Minute},
	spotcheck:    jobline.Backoff{time.Minute, 5 * time.Minute, 15 * time.Minute, 30 * time.Minute}, // 自动发布抽查清单没生成成
	homeBanner:   jobline.Backoff{time.Minute, 5 * time.Minute, 15 * time.Minute, 30 * time.Minute}, // 首页轮播图没建成
	reviewExpiry: jobline.Backoff{time.Minute, 5 * time.Minute, 15 * time.Minute, 30 * time.Minute},
	reviewTable:  jobline.Backoff{time.Minute, 5 * time.Minute, 15 * time.Minute, 30 * time.Minute},
}
