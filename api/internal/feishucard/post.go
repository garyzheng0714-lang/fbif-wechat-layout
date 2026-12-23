package feishucard

// PostText 飞书富文本（post）的文字元素。
func PostText(text string, bold bool) map[string]any {
	el := map[string]any{"tag": "text", "text": text}
	if bold {
		el["style"] = []string{"bold"}
	}
	return el
}

func PostLink(text, href string) map[string]any {
	return map[string]any{"tag": "a", "text": text, "href": href}
}

func PostAt(openID string) map[string]any {
	return map[string]any{"tag": "at", "user_id": openID}
}

func PostMessage(lines [][]any) map[string]any {
	return map[string]any{"zh_cn": map[string]any{"title": "", "content": lines}}
}
