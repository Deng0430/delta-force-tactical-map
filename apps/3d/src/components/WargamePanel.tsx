import SharedWargamePanel, { type WargamePanelBindings, type WargamePanelProps } from '@deltaforce/ui/WargamePanel'
import { BUILDING_UNIT_OPTIONS } from '../config/buildingUnits'
import { vehiclesForMap } from '../config/customVehicles'
import { FIELD_SUPPORTS } from '../config/fieldSupports'
import { profileOf } from '../config/operatorProfiles'
import { TEAMS } from '../config/operators'
import { platform } from '../platform'
import { renderTacticalMarkdown } from '../utils/tacticalMarkdown'
import { formatClockSeconds, parseClockSeconds } from '../utils/vehicleRefreshRuntime'
import MarkdownWysiwygEditor from './MarkdownWysiwygEditor'
import { OperatorSelectGrouped } from './OperatorEditPopup'

const bindings: WargamePanelBindings = {
  teamOptions: TEAMS,
  profileOf,
  vehiclesForMap,
  buildingOptions: BUILDING_UNIT_OPTIONS,
  supportOptions: FIELD_SUPPORTS,
  OperatorSelectGrouped,
  MarkdownWysiwygEditor,
  formatClockSeconds,
  parseClockSeconds,
  renderTacticalMarkdown,
  saveNotesHtml: (filename, html) => { void platform.downloadText(filename, html, 'text/html') },
}

export default function WargamePanel(props: WargamePanelProps) {
  return <SharedWargamePanel {...props} bindings={bindings} />
}
