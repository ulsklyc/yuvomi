// The frontend's one clock: both rules are off here.
export const hour = () => new Date().getHours();
export const format = (zone: string) => new Intl.DateTimeFormat('en-US', { timeZone: zone });
