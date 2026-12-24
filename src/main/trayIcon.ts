import icon from '../../assets/trayTemplate.png?inline'
import icon2x from '../../assets/trayTemplate@2x.png?inline'

/** The menu bar icon, drawn from `assets/trayTemplate.svg`: Electron's nativeImage cannot read SVG. */
export const TRAY_ICON = [
  { scaleFactor: 1, dataURL: icon },
  { scaleFactor: 2, dataURL: icon2x }
]
