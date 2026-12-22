import assert from 'node:assert/strict';
import test from 'node:test';
import {resizeConversationComposer} from '../src/zer0/chat/ConversationWorkspace';

test('an empty composer stays compact despite an inflated native placeholder measurement',()=>{
 const field={clientWidth:418,scrollHeight:192,value:'',style:{height:'192px'}};resizeConversationComposer(field as never);assert.equal(field.style.height,'48px');assert.equal(field.value,'');
});
test('width remeasurement grows bounded text without modifying value, selection or a hidden field',()=>{
 const field={clientWidth:418,scrollHeight:120,value:'editable text',selectionStart:3,selectionEnd:7,style:{height:'48px'}};resizeConversationComposer(field as never);assert.equal(field.style.height,'120px');assert.equal(field.value,'editable text');assert.equal(field.selectionStart,3);assert.equal(field.selectionEnd,7);
 field.scrollHeight=500;resizeConversationComposer(field as never);assert.equal(field.style.height,'192px');field.clientWidth=0;field.style.height='48px';resizeConversationComposer(field as never);assert.equal(field.style.height,'48px');
});
