import type { RuntimeAvailability, RuntimeAvailabilityV2 } from '../shared/contracts/runtimeAvailability';
import { unobservedModelReadiness } from '../shared/contracts/runtimeAvailability';
/** Synthetic observation, not a qualified model or execution grant. */
export const availabilityFixture: Pick<RuntimeAvailability,'schemaVersion'|'runtime'> = {
 schemaVersion:1,runtime:{state:'ready',loaded:true,codingLoaded:true,codingMatchesModel:true,visionLoaded:false,imageLoaded:false,imageAvailable:false,model:'synthetic',runtime:'mlx-lm',provider:null,codingModel:'synthetic'},
};

export async function disabledIdentityPresentation() {
 const {revalidateStudioAccess}=await import('../src/lib/zeroos/studioAccess');
 const original=globalThis.fetch;
 globalThis.fetch=async input=>String(input).endsWith('/health')?Response.json({ok:true,service:'zeroos-supervisor-api'}):Response.json({data:{status:'unavailable',state:'disabled'}});
 try{await revalidateStudioAccess();}finally{globalThis.fetch=original;}
}

/** A matched schema-2 fixture for explicitly versioned observation reads. */
const fixtureModel = {
  selection: 'assigned', compatibility: 'supported', fit: 'fits', admission: 'admitted',
  residency: 'loaded', readiness: 'ready', model: 'synthetic',
} as const;
export const availabilityV2Fixture: RuntimeAvailabilityV2 = {
  schemaVersion: 2, service: {lifecycle: 'ready', admission: 'open'}, chat: {...fixtureModel},
  coding: {...fixtureModel}, reasoning: 'available', research: unobservedModelReadiness,
  vision: {...unobservedModelReadiness, residency: 'cold'},
  image: {...unobservedModelReadiness, residency: 'cold', compatibility: 'unsupported'}, tester: 'idle', codingSharesChat: true,
};


export function connectedAvailabilityFixture(lifecycle: string, chatReady: boolean) {
  const open = lifecycle === 'ready' || lifecycle === 'active';
  return {
    ...availabilityV2Fixture,
    service: {lifecycle, admission: open ? 'open' : 'closed'},
    chat: open && chatReady ? fixtureModel : unobservedModelReadiness,
    coding: open && chatReady ? fixtureModel : unobservedModelReadiness,
    reasoning: open && chatReady ? 'available' : 'unknown',
    codingSharesChat: open && chatReady ? true : null,
    tester: open ? 'idle' : 'unavailable',
  };
}
