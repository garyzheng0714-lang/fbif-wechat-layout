package main

import "testing"

// 三种免登录链接的签名按 2026-12-15 前各自手写的算法定死：sha256("fbif-"+用途+"\x00"+AUTH_SESSION_SECRET) 作钥匙，
// HMAC-SHA256(用途:各段)。改了算法，已经发出去的卡片和群消息里的链接全都打不开。
func TestLinkSignaturesMatchIssuedLinks(t *testing.T) {
	t.Setenv("AUTH_SESSION_SECRET", " pin-secret-2026 ")
	cases := []struct {
		name, got, want string
	}{
		{"审核卡预览", publishPreviewSig(42), "30696f963584f02612bdd06f3ead9c26be1d56e42a616e3c83217a6f33d43efa"},
		{"外发改稿", externalDistributionEditSig(42), "9591e74495c874de919df2833e71ffe159a17a0faf3e686ff2908ad446e51715"},
		{"投稿预览测试线", contribPreviewSig("test", 7, 3), "6b1dce2a76ed466e718d59c79f921ee69b6c0d212295047c6392d2bb216a738e"},
		{"投稿预览正式线", contribPreviewSig("production", 7, 3), "dca6f57d7b55cf9c9cd942c04df443502972c08412f77d7095ee6267acee956d"},
	}
	for _, c := range cases {
		if c.got != c.want {
			t.Errorf("%s 签名 = %s，已发出的链接是 %s", c.name, c.got, c.want)
		}
	}
	if !externalDistributionEditSigValid(42, " "+cases[1].want+" ") {
		t.Error("外发改稿链接带空格的签名应当认")
	}
	if externalDistributionEditSig(0) != "" {
		t.Error("编号不合法时不签")
	}
	t.Setenv("AUTH_SESSION_SECRET", "")
	if publishPreviewSig(42) != "" || externalDistributionEditSig(42) != "" || contribPreviewSig("test", 7, 3) != "" {
		t.Error("没配密钥时三种签名都应为空")
	}
}
