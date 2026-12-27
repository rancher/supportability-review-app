// The names of the user's date and time format preferences (DATE_FORMAT and TIME_FORMAT
// of @shell/store/prefs, which can't be imported here: it fails the extension's type check)
const DATE_FORMAT = 'date-format';
const TIME_FORMAT = 'time-format';

// The user's date and time format, for dayjs
export function dateTimeFormat(getters: any): string {
  return `${getters['prefs/get'](DATE_FORMAT)} ${getters['prefs/get'](TIME_FORMAT)}`;
}
