package main

import (
	"fmt"
	"net/http"
	"strings"
	"testing"
)

func TestExternalAdminRejectsAmbiguousBody(t *testing.T) {
	const update = "external/update"
	const unpublish = "external-distribution/unpublish"
	account := fmt.Sprintf(`"account_id":%q,"reason":"test"`, testBaijiaAccountID)
	for _, tc := range []struct{ name, path, body string }{
		{"update_typo", update, `{"dryRun":true}`},
		{"update_tail", update, `{"dry_run":false} {"dry_run":true}`},
		{"unpublish_typo", unpublish, `{` + account + `,"dryRun":true}`},
		{"unpublish_tail", unpublish, `{` + account + `} {"dry_run":true}`},
		{"unpublish_junk", unpublish, `{` + account + `}x`},
		{"update_over_limit", update, `{}` + strings.Repeat(" ", 4095)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			env, robot, job := publishedWithPlatformsJob(t)
			mux := newPublishTestMux(t, env)
			target := fmt.Sprintf("/api/publish/jobs/%d/%s", job.ID, tc.path)
			updates, unpublishes := len(robot.updates), len(robot.unpublishes)
			rec := doPublishReq(mux, http.MethodPost, target, tc.body, true)
			if rec.Code != http.StatusBadRequest || len(robot.updates) != updates || len(robot.unpublishes) != unpublishes {
				t.Fatalf("status=%d updates=%d unpublishes=%d", rec.Code, len(robot.updates)-updates, len(robot.unpublishes)-unpublishes)
			}
		})
	}
}
