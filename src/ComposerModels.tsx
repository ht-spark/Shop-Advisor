import { Brain, Settings2 } from 'lucide-react';
import { supportsThinkingLevel, thinkingLevels, type ThinkingLevel } from './modelOptions';
import { OptionPicker, type PickerOption } from './OptionPicker';
import type { SavedModel } from './piApi';
import { cleanEdition } from './buildEdition';

export function ComposerModels({ models, model, onSelect, thinkingLevel, selectThinkingLevel, openSettings, allowRules = true }: {
  models: SavedModel[]; model: SavedModel | null; onSelect: (id: string) => void; openSettings: (trigger?: HTMLElement) => void;
  thinkingLevel?: ThinkingLevel; selectThinkingLevel: (level?: ThinkingLevel) => void; allowRules?: boolean;
}) {
  const modelOptions = models.map((item) => ({ value: item.id, label: item.model, description: new URL(item.endpoint).host }));
  const showRules = !cleanEdition && allowRules;
  const effectiveLevel = thinkingLevel ?? model?.thinkingLevel;
  const levels: PickerOption<ThinkingLevel | ''>[] = [{ value: '', label: '跟随模型设置', description: model?.thinkingLevel ? thinkingLevels[model.thinkingLevel] : '模型默认' }];
  if (model) {
    for (const [value, label] of Object.entries(thinkingLevels) as [ThinkingLevel, string][]) {
      const disabled = !supportsThinkingLevel(model, value);
      levels.push({ value, label, disabled, description: disabled ? '当前模型不支持' : undefined });
    }
  }
  return <div className="composer-pickers">
    <OptionPicker variant="model" label="选择模型" value={model?.id ?? ''} onChange={onSelect}
      summary={!showRules && !model ? '选择模型' : undefined}
      options={showRules ? [...modelOptions, { value: '', label: '规则演示' }] : modelOptions}
      footer={{ label: '管理模型', icon: <Settings2 size={15} aria-hidden="true" />, onClick: openSettings }} />
    {model && <OptionPicker variant="thinking" label="思考程度" value={thinkingLevel ?? ''} options={levels}
      summary={effectiveLevel ? thinkingLevels[effectiveLevel] : '默认'} icon={<Brain size={15} aria-hidden="true" />}
      onChange={(level) => selectThinkingLevel(level || undefined)} />}
  </div>;
}
