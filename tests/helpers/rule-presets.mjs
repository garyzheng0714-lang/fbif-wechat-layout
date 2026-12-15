// Go 生成的内置规则快照（api/testdata/rule-presets/<名>.json，api/rule_preset_snapshot_test.go 生成并守着）。
// 测试要内置的默认规则数据就从这里读，不手抄一份。每次调用都是新的一份，测试可以随便改。
import { readFileSync } from 'node:fs';

export function goRulePreset(name) {
  return JSON.parse(readFileSync(new URL(`../../api/testdata/rule-presets/${name}.json`, import.meta.url), 'utf8'));
}

// 公众号底部区块的内置默认：default = FBIF 原创/转载两套，foodtalks-series-default = 什么是系列。
export function goBottomBlocks(name) {
  return goRulePreset(name).config.modules.bottom_blocks;
}
