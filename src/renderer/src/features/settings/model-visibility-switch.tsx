import { Switch } from '@renderer/components/ui/switch'

export function ModelVisibilitySwitch({
  checked,
  disabled,
  onChange,
  label,
  testId,
}: {
  checked: boolean
  disabled?: boolean
  onChange: (next: boolean) => void
  label: string
  testId?: string
}) {
  return (
    <Switch
      type="button"
      checked={checked}
      aria-label={label}
      title={label}
      data-testid={testId}
      disabled={disabled}
      onCheckedChange={onChange}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') e.stopPropagation()
      }}
    />
  )
}
