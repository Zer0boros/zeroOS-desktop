/** Observed client description only; never authentication or account authority. */
import type {DeviceKind,DeviceSummary} from './helper2Rb3.js';
const UNKNOWN: DeviceSummary = Object.freeze({ name: 'Unknown device', kind: 'unknown', client: 'Unknown' });

export function describeUserAgent(ua: string | undefined): DeviceSummary {
  if (typeof ua !== 'string' || !ua || ua.length > 1024) return { ...UNKNOWN };
  const has = (re: RegExp) => re.test(ua);
  let name: string, kind: DeviceKind;
  if (has(/\biPhone\b/)) { name = 'iPhone'; kind = 'phone'; }
  else if (has(/\biPad\b/)) { name = 'iPad'; kind = 'tablet'; }
  else if (has(/\bAndroid\b/)) { const mobile = has(/\bMobile\b/); name = mobile ? 'Android phone' : 'Android tablet'; kind = mobile ? 'phone' : 'tablet'; }
  // Browsers do not say laptop or desktop; 'desktop' means "a computer".
  else if (has(/\bMacintosh\b/)) { name = 'Mac'; kind = 'desktop'; }
  else if (has(/\bWindows NT\b/)) { name = 'Windows PC'; kind = 'desktop'; }
  else if (has(/\bCrOS\b/)) { name = 'Chromebook'; kind = 'laptop'; }
  else if (has(/\bLinux\b|\bX11\b/)) { name = 'Linux computer'; kind = 'desktop'; }
  else return { ...UNKNOWN };
  const client = has(/\bzeroOS\/\d/) ? 'zeroOS app'
    : has(/\bEdg(?:e|A|iOS)?\//) ? 'Edge'
    : has(/\b(?:Firefox|FxiOS)\//) ? 'Firefox'
    : has(/\b(?:CriOS|Chrome)\//) ? 'Chrome'
    : has(/\bSafari\//) && has(/\bVersion\//) ? 'Safari'
    : 'Browser';
  return { name, kind, client };
}

/** Display label only: the stored/wire device names stay 'Mac' and 'Unknown device'. */
export const deviceDisplayName = (name: string): string => DEVICE_DISPLAY_NAME[name] ?? name;
export const DEVICE_DISPLAY_NAME: Readonly<Record<string,string>> = Object.freeze({ Mac: 'Computer', 'Unknown device': 'Unknown sign-in' });
export function clientDeviceLabel(ua:string|undefined):string {
 const d=describeUserAgent(ua);const name=DEVICE_DISPLAY_NAME[d.name]??d.name;return d.kind==='unknown'?name:name+' · '+d.client;
}
