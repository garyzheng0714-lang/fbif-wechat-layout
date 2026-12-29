package main

import "testing"

func TestOrdinaryCreateReconciliationWindow(t *testing.T) {
	if canReconcileOrdinaryCreate(publishStageStagingCreating, true) {
		t.Error("cannot clear a create intent before the outstanding request returns")
	}
	if !canReconcileOrdinaryCreate(publishStageStagingCreating, false) {
		t.Error("must still allow binding an existing draft during creation")
	}
	if !canReconcileOrdinaryCreate(publishStageReconciliationRequired, true) {
		t.Error("confirmed absence after reconciliation must allow a new attempt")
	}
	if !canReconcileOrdinaryCreate(publishStageReconciliationRequired, false) {
		t.Error("must allow binding an existing draft after interruption")
	}
	if canReconcileOrdinaryCreate(publishStageStaging, true) || canReconcileOrdinaryCreate(publishStageAwaitingReview, false) {
		t.Error("must reject reconciliation outside the create and reconciliation stages")
	}
}
