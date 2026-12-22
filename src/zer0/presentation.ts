export type ContextTab = 'Context' | 'Changes' | 'Tests' | 'Preview';
type Layout = 'desktop' | 'drawer' | 'compact';
export type Overlay = 'navigation' | 'context' | null;
export interface Presentation {
  layout: Layout;
  navigationCollapsed: boolean;
  contextCollapsed: boolean;
  overlay: Overlay;
  tab: ContextTab;
  rightWidth: number;
}
export type PresentationAction =
  | { type: 'toggle-navigation' }
  | { type: 'toggle-context' }
  | { type: 'close-context' }
  | { type: 'close-overlay' }
  | { type: 'select-tab'; tab: ContextTab }
  | { type: 'resize'; width: number }
  | { type: 'resize-right'; width: number };

export const RIGHT_COLUMN_MIN=260,RIGHT_COLUMN_MAX=1100,CHAT_COLUMN_MIN=350;
export function rightColumnWidth(width:number,available=RIGHT_COLUMN_MAX){
  return Math.min(RIGHT_COLUMN_MAX,Math.max(RIGHT_COLUMN_MIN,available),Math.max(RIGHT_COLUMN_MIN,Math.round(width)));
}

function layoutAt(width: number): Layout {
  return width >= 1240 ? 'desktop' : width >= 1100 ? 'drawer' : 'compact';
}
export function createPresentation(width: number): Presentation {
  // Review starts closed. The conversation owns the explicit open request.
  return { layout: layoutAt(width), navigationCollapsed: false, contextCollapsed: true, overlay: null, tab: 'Context', rightWidth: 530 };
}
export function visiblePanels(state: Presentation): { navigation: 'expanded' | 'compact'; context: boolean } {
  return {
    navigation: state.layout === 'compact' || state.navigationCollapsed ? 'compact' : 'expanded',
    context: state.layout === 'desktop' ? !state.contextCollapsed : state.overlay === 'context',
  };
}
export function presentationReducer(state: Presentation, action: PresentationAction): Presentation {
  switch (action.type) {
    case 'toggle-navigation':
      return state.layout === 'compact'
        ? { ...state, overlay: state.overlay === 'navigation' ? null : 'navigation' }
        : { ...state, navigationCollapsed: !state.navigationCollapsed, overlay: null };
    case 'toggle-context':
      return state.layout === 'desktop'
        ? { ...state, contextCollapsed: !state.contextCollapsed, overlay: null }
        : { ...state, overlay: state.overlay === 'context' ? null : 'context' };
    case 'close-context':
      return state.contextCollapsed && state.overlay !== 'context' ? state
        : { ...state, contextCollapsed: true, overlay: state.overlay === 'context' ? null : state.overlay };
    case 'close-overlay': return state.overlay === null ? state : { ...state, overlay: null };
    case 'select-tab': return { ...state, tab: action.tab };
    case 'resize-right': return { ...state, rightWidth: rightColumnWidth(action.width) };
    case 'resize': {
      const layout = layoutAt(action.width);
      return layout === state.layout ? state : { ...state, layout, overlay: null };
    }
  }
}
