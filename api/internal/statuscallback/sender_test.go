package statuscallback

import (
	"encoding/json"
	"testing"
)

func TestStampAndBody(t *testing.T) {
	t.Parallel()
	var rec Record
	// No URL -> never stamps.
	if Stamp(&rec, map[string]string{"s": "a"}, "fp1", "2026-12-23T00:00:00Z") {
		t.Fatal("empty URL should not queue")
	}

	rec.URL = "https://feed.example/cb"
	if !Stamp(&rec, map[string]string{"s": "a"}, "fp1", "2026-12-23T00:00:00Z") {
		t.Fatal("first stamp should queue")
	}
	if rec.Seq != 1 || rec.Fingerprint != "fp1" {
		t.Fatalf("unexpected record after first stamp: %+v", rec)
	}
	// Identical fingerprint -> no-op.
	if Stamp(&rec, map[string]string{"s": "a"}, "fp1", "2026-12-23T00:01:00Z") || rec.Seq != 1 {
		t.Fatalf("duplicate fingerprint should not advance seq: %+v", rec)
	}

	// DeadLetter clears on new version; Gone stays refused.
	rec.State = DeadLetter
	rec.Error = "timeout"
	if !Stamp(&rec, map[string]string{"s": "b"}, "fp2", "2026-12-23T00:02:00Z") {
		t.Fatal("new version should clear dead_letter and re-queue")
	}
	if rec.Seq != 2 || rec.State != "" || rec.Error != "" {
		t.Fatalf("dead_letter not cleared: %+v", rec)
	}

	rec.State = Gone
	if Stamp(&rec, map[string]string{"s": "c"}, "fp3", "2026-12-23T00:03:00Z") {
		t.Fatal("gone endpoint must not queue")
	}

	body, err := Body("publish.job.status", 42, rec.Seq, rec.QueuedAt, rec.Snapshot)
	if err != nil {
		t.Fatal(err)
	}
	var decoded struct {
		Type string `json:"type"`
		Data struct {
			JobID int64 `json:"job_id"`
			Seq   int64 `json:"seq"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &decoded); err != nil {
		t.Fatal(err)
	}
	if decoded.Type != "publish.job.status" || decoded.Data.JobID != 42 || decoded.Data.Seq != 3 {
		t.Fatalf("unexpected Body JSON: %s", body)
	}
}
