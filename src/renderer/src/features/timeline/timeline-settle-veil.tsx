import { TIMELINE_SKELETON_ROWS } from './timeline-settle'

export type TimelineSettlePhase = 'off' | 'covering' | 'leaving'

export function TimelineSettleVeil({ phase }: { phase: TimelineSettlePhase }) {
  if (phase === 'off') return null
  return (
    <div
      data-pi-slot="timeline-settle-veil"
      aria-hidden
      className={`timeline-settle-veil${phase === 'leaving' ? ' is-leaving' : ''}`}
    >
      <div className="timeline-settle-skeleton">
        {TIMELINE_SKELETON_ROWS.map((row, index) => (
          <div key={index} className={`timeline-settle-row is-${row.role}`}>
            {row.lines.map((width, lineIndex) => (
              <span key={lineIndex} className="timeline-settle-line" style={{ width }} />
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}
