// bottomBlocksFromPreset 从预设取 bottom_blocks 模块（缺省给空模块，避免编辑器空指针）。
export function bottomBlocksFromPreset(preset) {
  const raw = preset && preset.config && preset.config.modules && preset.config.modules.bottom_blocks;
  if (raw && typeof raw === 'object') return JSON.parse(JSON.stringify(raw));
  return { schema_version: 2, enabled: false, presets: [] };
}
