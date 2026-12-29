const OTHER_EU_ZONES = [
  'Atlantic/Canary',
  'Atlantic/Madeira',
  'Atlantic/Azores',
  'Atlantic/Reykjavik',
  'Atlantic/Faroe',
  'Asia/Nicosia',
  'Asia/Famagusta',
]

// shortcut: region guessed from the browser time zone (wrong for VPN users and travellers), upgrade to a Netlify edge function with geo lookup if exact country matters
// Europe/ deliberately includes the UK, Switzerland and Norway, which have equivalent consent rules
export function isEuTimeZone(tz: string): boolean {
  return tz.startsWith('Europe/') || OTHER_EU_ZONES.includes(tz)
}
