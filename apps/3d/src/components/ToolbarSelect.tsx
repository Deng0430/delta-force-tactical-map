import ToolbarSelect, { type ToolbarSelectProps } from '@deltaforce/ui/ToolbarSelect'
import { platform } from '../platform'

export default function PlatformToolbarSelect<TMenu extends string>(props: Omit<ToolbarSelectProps<TMenu>, 'interaction'>) {
  return <ToolbarSelect {...props} interaction={platform.kind === 'android' ? 'android' : 'standard'} />
}
