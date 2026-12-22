import { Mark } from '../../components/zeroos/Mark';

/** Compatibility identity; artwork stays owned by the actual zeroOS Mark. */
export function ZER0Mark({className=''}:{className?:string}) {
  return <Mark variant="normal" className={`zer0-mark ${className}`} />;
}
