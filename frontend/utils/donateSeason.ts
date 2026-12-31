// December 1 through January 10 inclusive, in the date's local time
export function isDonateSeason(d: Date): boolean {
  return d.getMonth() === 11 || (d.getMonth() === 0 && d.getDate() <= 10)
}
