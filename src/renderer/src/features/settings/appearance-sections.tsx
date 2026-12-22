import { NumberInput } from '@renderer/components/ui/number-input'
import { useState, type DragEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { Switch } from '@renderer/components/ui/switch'
import { RotateCcw } from '@renderer/components/icons'
import { cn } from '@renderer/lib/utils'
import type { TimelineUserMessageStyle } from '@shared/timeline-settings'
import {
  COMPOSER_ACCESSORY_MODES,
  COMPOSER_BRANCH_MODES,
  COMPOSER_CONTEXT_POSITIONS,
  COMPOSER_CONTEXT_STYLES,
  COMPOSER_PRESETS,
  COMPOSER_WORKTREE_MODES,
  DEFAULT_UI_CUSTOMIZATION,
  MID_TURN_PROSE_STYLES,
  SHELL_RIGHT_TAB_STYLES,
  type ComposerToolbarItemId,
  type UiCustomization,
} from '@shared/ui-customization'
import { Seg, SettingRow, SettingsSection } from './settings-page-shared'

export { Seg }
import { btnCompact } from './settings-controls'
import {
  DEFAULT_SHELL_LAYOUT_PATCH,
} from './workbench-customizer-controls'

type UiProps = { ui: UiCustomization; onUiChange: (patch: Partial<UiCustomization>) => void }

/** Slider with its value on the right; double-click resets. */
function Range({
  value,
  min,
  max,
  step,
  format,
  label,
  onChange,
  onReset,
}: {
  value: number
  min: number
  max: number
  step: number
  format: (n: number) => string
  label: string
  onChange: (n: number) => void
  onReset: () => void
}) {
  return (
    <div className="settings-range">
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={value}
        onDoubleClick={onReset}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      <span>{format(value)}</span>
    </div>
  )
}

function SwitchRow({
  label,
  description,
  checked,
  onChange,
  slot,
  disabled,
}: {
  label: string
  description?: string
  checked: boolean
  onChange: (next: boolean) => void
  slot?: string
  disabled?: boolean
}) {
  return (
    <SettingRow label={label} description={description} hoverSlot={slot} className={cn(disabled && 'opacity-50')}>
      <Switch checked={checked} disabled={disabled} aria-label={label} onCheckedChange={onChange} />
    </SettingRow>
  )
}

const W = 'settings:appearance.workbench'

export function AppearanceLayoutSections({ ui, onUiChange }: UiProps) {
  const { t } = useTranslation()
  const W = 'settings:appearance.workbench'
  return (
    <>
      <SettingsSection
        title={t('settings:appearance.tabs.layout')}
        action={
          <button type="button" className={btnCompact} onClick={() => onUiChange(DEFAULT_SHELL_LAYOUT_PATCH)}>
            <RotateCcw className="h-3 w-3" />
            {t(`${W}.resetDefault`)}
          </button>
        }
      >
        <SwitchRow
          slot="shell-top-bar"
          label={t(`${W}.shellTopBarCompact`)}
          description={t(`${W}.shellTopBarCompactDesc`)}
          checked={ui.shellTopBarCompact}
          onChange={(shellTopBarCompact) => onUiChange({ shellTopBarCompact })}
        />
        <SwitchRow
          slot="shell-status-bar"
          label={t(`${W}.shellStatusBarVisible`)}
          description={t(`${W}.shellStatusBarVisibleDesc`)}
          checked={ui.shellStatusBarVisible}
          onChange={(shellStatusBarVisible) => onUiChange({ shellStatusBarVisible })}
        />
        {ui.shellStatusBarVisible ? (
          <SwitchRow
            slot="shell-status-bar"
            label={t(`${W}.shellStatusBarCompact`)}
            description={t(`${W}.shellStatusBarCompactDesc`)}
            checked={ui.shellStatusBarCompact}
            onChange={(shellStatusBarCompact) => onUiChange({ shellStatusBarCompact })}
          />
        ) : null}
        <SettingRow label={t(`${W}.shellCornerRadius`)}>
          <Range
            label={t(`${W}.shellCornerRadius`)}
            value={ui.shellCornerRadius}
            min={0}
            max={20}
            step={2}
            format={(n) => `${n}px`}
            onChange={(shellCornerRadius) => onUiChange({ shellCornerRadius })}
            onReset={() => onUiChange({ shellCornerRadius: DEFAULT_UI_CUSTOMIZATION.shellCornerRadius })}
          />
        </SettingRow>
        <SwitchRow
          slot="shell-hairlines"
          label={t(`${W}.shellShowHairlines`)}
          description={t(`${W}.shellShowHairlinesDesc`)}
          checked={ui.shellShowHairlines}
          onChange={(shellShowHairlines) => onUiChange({ shellShowHairlines })}
        />
      </SettingsSection>


      <SettingsSection title={t(`${W}.shellGroupRightPanels`)}>
        <SettingRow label={t(`${W}.shellRightTabStyleLabel`)}>
          <Seg
            value={ui.shellRightTabStyle}
            onChange={(shellRightTabStyle) => onUiChange({ shellRightTabStyle })}
            options={SHELL_RIGHT_TAB_STYLES.map((id) => ({ id, label: t(`${W}.shellRightTabStyles.${id}`) }))}
          />
        </SettingRow>
        <SwitchRow slot="right-dock-launchpad" label={t(`${W}.shellLaunchpadShowSearch`)} description={t(`${W}.shellLaunchpadShowSearchDesc`)} checked={ui.shellLaunchpadShowSearch} onChange={(shellLaunchpadShowSearch) => onUiChange({ shellLaunchpadShowSearch })} />
        <SwitchRow slot="right-dock-launchpad" label={t(`${W}.shellLaunchpadCompact`)} description={t(`${W}.shellLaunchpadCompactDesc`)} checked={ui.shellLaunchpadCompact} onChange={(shellLaunchpadCompact) => onUiChange({ shellLaunchpadCompact })} />
      </SettingsSection>
    </>
  )
}

export function AppearanceComposerSections({ ui, onUiChange }: UiProps) {
  const { t } = useTranslation()
  const showContext = ui.composerContextPosition !== 'hidden'
  return (
    <>
      <SettingsSection title={t(`${W}.composerSectionTitle`)} description={t(`${W}.composerSectionDesc`)}>
        <SettingRow
          label={t(`${W}.composerPresetLabel`)}
          description={t(`${W}.composerPresets.${ui.composerPreset}Hint`)}
          hoverSlot="composer-shell"
        >
          <Seg
            value={ui.composerPreset}
            onChange={(composerPreset) => onUiChange({ composerPreset })}
            options={COMPOSER_PRESETS.map((id) => ({ id, label: t(`${W}.composerPresets.${id}`), title: t(`${W}.composerPresets.${id}Hint`) }))}
          />
        </SettingRow>
        <SettingRow label={t(`${W}.composerMaxHeight`)} hoverSlot="composer-input">
          <Range
            label={t(`${W}.composerMaxHeight`)}
            value={ui.composerMaxHeight}
            min={80}
            max={320}
            step={8}
            format={(n) => `${n}px`}
            onChange={(composerMaxHeight) => onUiChange({ composerMaxHeight })}
            onReset={() => onUiChange({ composerMaxHeight: DEFAULT_UI_CUSTOMIZATION.composerMaxHeight })}
          />
        </SettingRow>
        <SettingRow label={t(`${W}.composerAccessoryLabel`)} hoverSlot="composer-accessory">
          <Seg
            value={ui.composerAccessoryMode}
            onChange={(composerAccessoryMode) => onUiChange({ composerAccessoryMode })}
            options={COMPOSER_ACCESSORY_MODES.map((id) => ({ id, label: t(`${W}.composerAccessory.${id}`) }))}
          />
        </SettingRow>
        <SwitchRow
          slot="composer-metrics"
          label={t(`${W}.composerTpsLabel`)}
          checked={ui.composerShowTps}
          onChange={(composerShowTps) => onUiChange({ composerShowTps })}
        />
      </SettingsSection>


      <SettingsSection title={t(`${W}.contextStripTitle`)} description={t(`${W}.contextStripDesc`)}>
        <SettingRow label={t(`${W}.contextPositionLabel`)} hoverSlot="composer-context-strip">
          <Seg
            value={ui.composerContextPosition}
            onChange={(composerContextPosition) => onUiChange({ composerContextPosition })}
            options={COMPOSER_CONTEXT_POSITIONS.map((id) => ({ id, label: t(`${W}.contextPositions.${id}`) }))}
          />
        </SettingRow>
        {showContext && ui.composerContextPosition !== 'statusbar' ? (
          <SettingRow label={t(`${W}.contextStyleLabel`)} hoverSlot="composer-context-strip">
            <Seg
              value={ui.composerContextStyle}
              onChange={(composerContextStyle) => onUiChange({ composerContextStyle })}
              options={COMPOSER_CONTEXT_STYLES.map((id) => ({ id, label: t(`${W}.contextStyles.${id}`) }))}
            />
          </SettingRow>
        ) : null}
        {showContext ? (
          <>
            <SettingRow label={t(`${W}.contextWorktreeLabel`)} hoverSlot="composer-worktree-btn">
              <Seg
                value={ui.composerWorktreeMode}
                onChange={(composerWorktreeMode) => onUiChange({ composerWorktreeMode })}
                options={COMPOSER_WORKTREE_MODES.map((id) => ({ id, label: t(`${W}.contextWorktreeModes.${id}`) }))}
              />
            </SettingRow>
            <SettingRow label={t(`${W}.contextBranchLabel`)} hoverSlot="composer-branch-btn">
              <Seg
                value={ui.composerBranchMode}
                onChange={(composerBranchMode) => onUiChange({ composerBranchMode })}
                options={COMPOSER_BRANCH_MODES.map((id) => ({ id, label: t(`${W}.contextBranchModes.${id}`) }))}
              />
            </SettingRow>
            <SwitchRow
              slot="composer-context-strip"
              label={t(`${W}.contextSwapLabel`)}
              checked={ui.composerContextSwapped}
              onChange={(composerContextSwapped) => onUiChange({ composerContextSwapped })}
            />
          </>
        ) : null}
      </SettingsSection>
    </>
  )
}

export function AppearanceTimelineSection({
  ui,
  onUiChange,
  userMessageStyle,
  onUserMessageStyleChange,
  visibleTurns,
  onVisibleTurnsChange,
  maxAutoExpandedTools,
  onMaxAutoExpandedToolsChange,
}: UiProps & {
  userMessageStyle: TimelineUserMessageStyle
  onUserMessageStyleChange: (style: TimelineUserMessageStyle) => void
  visibleTurns: number
  onVisibleTurnsChange: (n: number) => void
  maxAutoExpandedTools: number
  onMaxAutoExpandedToolsChange: (n: number) => void
}) {
  const { t } = useTranslation()
  const fullWidth = ui.chatColumnMax === 0
  const numberCls =
    'h-8 w-20 rounded-md border border-input bg-background px-2 text-right font-mono text-[12px] tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
  return (
    <SettingsSection title={t('settings:appearance.timeline')}>
      <SettingRow
        label={t('settings:appearance.timelineUserMessageStyle')}
        description={t('settings:appearance.timelineUserMessageStyleDesc')}
        hoverSlot="timeline-user-bubble"
      >
        <Seg
          value={userMessageStyle}
          onChange={onUserMessageStyleChange}
          options={[
            { id: 'bubble', label: t('settings:appearance.timelineUserMessageBubble') },
            { id: 'prompt-card', label: t('settings:appearance.timelineUserMessagePromptCard') },
          ]}
        />
      </SettingRow>
      <SettingRow label={t(`${W}.midProseTitle`)} description={t(`${W}.midProseDesc`)} hoverSlot="timeline-mid-prose">
        <Seg
          value={ui.midTurnProseStyle}
          onChange={(midTurnProseStyle) => onUiChange({ midTurnProseStyle })}
          options={MID_TURN_PROSE_STYLES.map((id) => ({ id, label: t(`${W}.midProse.${id}`) }))}
        />
      </SettingRow>
      <SettingRow label={t(`${W}.readingFontSize`)} hoverSlot="timeline-column">
        <Range
          label={t(`${W}.readingFontSize`)}
          value={ui.chatFontSize}
          min={12.5}
          max={17}
          step={0.5}
          format={(n) => `${n}px`}
          onChange={(chatFontSize) => onUiChange({ chatFontSize })}
          onReset={() => onUiChange({ chatFontSize: DEFAULT_UI_CUSTOMIZATION.chatFontSize })}
        />
      </SettingRow>
      <SettingRow label={t(`${W}.readingLineHeight`)} hoverSlot="timeline-column">
        <Range
          label={t(`${W}.readingLineHeight`)}
          value={ui.chatLineHeight}
          min={1.45}
          max={1.9}
          step={0.02}
          format={(n) => n.toFixed(2)}
          onChange={(chatLineHeight) => onUiChange({ chatLineHeight })}
          onReset={() => onUiChange({ chatLineHeight: DEFAULT_UI_CUSTOMIZATION.chatLineHeight })}
        />
      </SettingRow>
      <SettingRow label={t(`${W}.readingColumnWidth`)} hoverSlot="timeline-column">
        <div className="flex flex-wrap items-center justify-end gap-3">
          {!fullWidth ? (
            <Range
              label={t(`${W}.readingColumnWidth`)}
              value={ui.chatColumnMax}
              min={640}
              max={1280}
              step={20}
              format={(n) => `${n}px`}
              onChange={(chatColumnMax) => onUiChange({ chatColumnMax })}
              onReset={() => onUiChange({ chatColumnMax: DEFAULT_UI_CUSTOMIZATION.chatColumnMax })}
            />
          ) : null}
          <Seg
            value={fullWidth ? 'full' : 'limit'}
            onChange={(v) => onUiChange({ chatColumnMax: v === 'full' ? 0 : DEFAULT_UI_CUSTOMIZATION.chatColumnMax })}
            options={[
              { id: 'limit', label: t('settings:appearance.columnLimited') },
              { id: 'full', label: t(`${W}.fullWidth`) },
            ]}
          />
        </div>
      </SettingRow>
      <SettingRow label={t('settings:appearance.timelineVisibleTurns')} description={t('settings:appearance.timelineVisibleTurnsDesc')}>
        <NumberInput
          min={1}
          max={200}
          step={1}
          value={visibleTurns}
          aria-label={t('settings:appearance.timelineVisibleTurns')}
          onChange={(e) => {
            const n = Number(e.target.value)
            if (Number.isFinite(n)) onVisibleTurnsChange(n)
          }}
          className={numberCls}
        />
      </SettingRow>
      <SettingRow
        label={t('settings:appearance.timelineToolAutoExpandMax')}
        description={t('settings:appearance.timelineToolAutoExpandMaxDesc')}
      >
        <NumberInput
          min={0}
          max={50}
          step={1}
          value={maxAutoExpandedTools}
          aria-label={t('settings:appearance.timelineToolAutoExpandMax')}
          onChange={(e) => {
            const n = Number(e.target.value)
            if (Number.isFinite(n)) onMaxAutoExpandedToolsChange(n)
          }}
          className={numberCls}
        />
      </SettingRow>
    </SettingsSection>
  )
}
