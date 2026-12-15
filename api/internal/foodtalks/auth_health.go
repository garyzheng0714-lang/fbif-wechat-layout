package foodtalks

import "sync"

// AuthHealth 记录最近一次「有鉴权结论」的 FoodTalks 响应，供监控直接报凭证失效。
// 2026-09-24 事故：token 失效后监控 17 小时全绿，之后也只剩「对账积压」这种间接信号。
// 结论只看先后：401/JSON 403 记失效，任何 2xx（含业务 code!=0）记有效；网络错与 5xx
// 不是鉴权证据，不记录。状态只在进程内：重启后清零，下一次 FoodTalks 调用
// （后台对账最迟 30 分钟一轮）会重新得出结论。
type AuthHealth struct {
	mu       sync.Mutex
	seq      uint64
	lastOK   uint64
	lastFail uint64
	// flipped 结论从有效翻成失效或反过来时挨个调（叫醒看门狗、接着做等凭证的任务）；放锁后调。
	flipped []func()
}

// OnFlip 结论翻转时调 fn。
func (h *AuthHealth) OnFlip(fn func()) {
	if h == nil || fn == nil {
		return
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	h.flipped = append(h.flipped, fn)
}

// Watched 有没有人在等结论翻转。
func (h *AuthHealth) Watched() bool {
	if h == nil {
		return false
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	return len(h.flipped) > 0
}

// Record 记一次鉴权结论：ok 是凭证被接受。
func (h *AuthHealth) Record(ok bool) {
	if h == nil {
		return
	}
	h.mu.Lock()
	was := h.lastFail > h.lastOK
	h.seq++
	if ok {
		h.lastOK = h.seq
	} else {
		h.lastFail = h.seq
	}
	var listeners []func()
	if was != (h.lastFail > h.lastOK) {
		listeners = append(listeners, h.flipped...)
	}
	h.mu.Unlock()
	for _, fn := range listeners {
		fn()
	}
}

// Invalid 最近一次有鉴权结论的响应说凭证失效。
func (h *AuthHealth) Invalid() bool {
	if h == nil {
		return false
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.lastFail > h.lastOK
}
