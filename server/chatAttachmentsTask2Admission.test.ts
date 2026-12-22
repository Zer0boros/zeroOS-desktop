import test from 'node:test';import assert from 'node:assert/strict';import {validateCurrentDocuments} from '../shared/contracts/chatAttachments.js';import {zipFixture} from './fixtures/chatZipFixture.js';
const zip={id:'file_zip',name:'read.zip',kind:'file' as const,dataUrl:'data:application/zip;base64,'+zipFixture([{name:'read.txt'}]).toString('base64')};
test('reviewed Task1 lacks ZIP admission; Task2 must accept retained ZIP bytes',()=>assert.doesNotThrow(()=>validateCurrentDocuments([zip])));
test('ZIP must be sole selection',()=>assert.throws(()=>validateCurrentDocuments([zip,{id:'f',kind:'file',name:'other.txt',dataUrl:'data:text/plain;base64,YQ=='}]),/sole|alone|separately/));
