package main

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"os"
	"strings"
)

// linkSignature 免登录链接的签名：HMAC-SHA256，钥匙是由 AUTH_SESSION_SECRET 按用途派生的独立子密钥
// （"fbif-"+purpose），消息是 purpose 和各段用 ":" 连起来；一种用途的签名打不开另一种。没配密钥返回空串。
func linkSignature(purpose string, parts ...string) string {
	secret := strings.TrimSpace(os.Getenv("AUTH_SESSION_SECRET"))
	if secret == "" {
		return ""
	}
	derived := sha256.Sum256(append([]byte("fbif-"+purpose+"\x00"), []byte(secret)...))
	mac := hmac.New(sha256.New, derived[:])
	mac.Write([]byte(purpose + ":" + strings.Join(parts, ":")))
	return hex.EncodeToString(mac.Sum(nil))
}
