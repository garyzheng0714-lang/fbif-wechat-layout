package main

// ai_models.go — 本服务唯一的大模型入口装配层；协议、流式保活、重试与 token 统计在 api/internal/ai。

import (
	"context"
	"errors"
	"net/http"
	"time"

	"fbif-wechat-layout/api/internal/ai"
)

type (
	aiTier       = ai.Tier
	aiTokenUsage = ai.TokenUsage
	aiUsage      = ai.Usage
)

const (
	mimoResponsesPath = ai.ResponsesPath
	mimoChatPath      = ai.ChatPath
	aiTierPro         = ai.TierPro
	aiTierFlash       = ai.TierFlash
	aiTierVision      = ai.TierVision
)

func aiModel(tier aiTier) string { return aiModelSetting(tier == aiTierFlash) }

var (
	errAIKeyMissing   = errors.New(mimoAPIKeyEnv + " 未配置")
	errAIStalled      = ai.ErrStalled
	aiHTTPClient      = &http.Client{CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse }}
	aiIdleTimeout     = 2 * time.Minute
	aiCallMaxDuration = 15 * time.Minute
	aiRetryDelays     = []time.Duration{2 * time.Second, 6 * time.Second}
)

func currentAIClient() *ai.Client {
	return &ai.Client{
		Credential:  aiCredential,
		HTTPClient:  aiHTTPClient,
		IdleTimeout: aiIdleTimeout,
		MaxDuration: aiCallMaxDuration,
		RetryDelays: aiRetryDelays,
	}
}

func aiCredential(ctx context.Context) (key, baseURL string, err error) {
	hub, on, err := hubSecrets()
	if on {
		if err != nil {
			return "", "", err
		}
		cred := hub.Credential(ctx)
		if cred == nil {
			return "", "", errHubMimoMissing
		}
		return cred.key, cred.origin + "/v1", nil
	}
	if key = aiAPIKey(); key == "" {
		return "", "", errAIKeyMissing
	}
	return key, aiBaseURL(), nil
}

func aiConfigured() bool {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	_, _, err := aiCredential(ctx)
	return err == nil
}

func withAIUsage(ctx context.Context, rec *aiUsage) context.Context { return ai.WithUsage(ctx, rec) }

func aiResponsesCall(ctx context.Context, model, systemPrompt string, userContent []map[string]any) (string, error) {
	return currentAIClient().Responses(ctx, model, systemPrompt, userContent)
}

func aiRewriteCall(ctx context.Context, model, systemPrompt, text string) (string, error) {
	return currentAIClient().Rewrite(ctx, model, systemPrompt, text)
}

func aiExtractChatText(respBody []byte, statusCode int) (string, error) {
	return ai.ExtractChatText(respBody, statusCode)
}
