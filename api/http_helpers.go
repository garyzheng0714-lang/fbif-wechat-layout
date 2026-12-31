package main

import (
	"net/http"

	"fbif-wechat-layout/api/internal/httpx"
)

func handleUnknownAPI(w http.ResponseWriter, r *http.Request) { httpx.HandleUnknownAPI(w, r) }
func withSecurityHeaders(next http.Handler) http.Handler      { return httpx.WithSecurityHeaders(next) }
func writeJSON(w http.ResponseWriter, status int, v any) error {
	return httpx.WriteJSON(w, status, v)
}
func writeError(w http.ResponseWriter, status int, msg string) {
	httpx.WriteError(w, status, msg)
}
func sameOrigin(r *http.Request) bool { return httpx.SameOrigin(r) }
func linkSignature(purpose string, parts ...string) string {
	return httpx.LinkSignature(authSessionSecret(), purpose, parts...)
}
