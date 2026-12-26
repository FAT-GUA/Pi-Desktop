import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { Seg, SettingsSearchContext, SettingsSection, SettingRow } from './settings-page-shared'

describe('Settings search presentation', () => {
  it('filters by the row label or description and keeps controls labelled', () => {
    render(<SettingsSearchContext.Provider value="sound"><SettingsSection title="Notifications"><SettingRow label="Sound" description="Play a tone"><input /></SettingRow><SettingRow label="Language"><select /></SettingRow></SettingsSection></SettingsSearchContext.Provider>)
    expect(screen.getByRole('group', { name: 'Sound' })).toBeInTheDocument()
    expect(screen.queryByText('Language')).not.toBeInTheDocument()
  })

  it('should_keep_a_row_when_search_matches_an_option', () => {
    render(<SettingsSearchContext.Provider value="phosphor"><SettingsSection title="Icons"><SettingRow label="Icon style"><button>Phosphor</button><button>Lucide</button></SettingRow></SettingsSection></SettingsSearchContext.Provider>)
    expect(screen.getByRole('button', { name: 'Phosphor' })).toBeInTheDocument()
  })

  it('searches nested Seg labels without indexing arbitrary options props or hidden IDs', () => {
    function OtherControl(_props: { options: { label: string }[] }) {
      return <button>Other option</button>
    }
    render(
      <SettingsSearchContext.Provider value="phosphor">
        <SettingsSection title="Appearance">
          <SettingRow label="Icon style">
            <div>
              <Seg value="a" onChange={() => {}} options={[{ id: 'a', label: 'Lucide' }, { id: 'b', label: <span>Phosphor</span> }]} />
            </div>
          </SettingRow>
          <SettingRow label="Unrelated"><OtherControl options={[{ label: 'Phosphor' }]} /></SettingRow>
          <SettingRow label="Hidden ID"><Seg value="phosphor" onChange={() => {}} options={[{ id: 'phosphor', label: 'Default' }]} /></SettingRow>
        </SettingsSection>
      </SettingsSearchContext.Provider>,
    )
    expect(screen.getByRole('group', { name: 'Icon style' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Phosphor', pressed: false })).toBeInTheDocument()
    expect(screen.queryByText('Unrelated')).not.toBeInTheDocument()
    expect(screen.queryByText('Hidden ID')).not.toBeInTheDocument()
  })

  it('keeps every row when a section title matches', () => {
    render(<SettingsSearchContext.Provider value="notifications"><SettingsSection title="Notifications"><SettingRow label="Sound"><input /></SettingRow><SettingRow label="Delivery"><select /></SettingRow></SettingsSection></SettingsSearchContext.Provider>)
    expect(screen.getByText('Sound')).toBeInTheDocument()
    expect(screen.getByText('Delivery')).toBeInTheDocument()
  })

  it('should_keep_collapsed_advanced_section_visible', () => {
    render(
      <SettingsSection
        title="Workers"
        action={<button type="button">Show advanced</button>}
      >
        {false ? <SettingRow label="Max workers"><input /></SettingRow> : null}
      </SettingsSection>,
    )
    expect(screen.getByText('Workers')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Show advanced' })).toBeInTheDocument()
  })
})
