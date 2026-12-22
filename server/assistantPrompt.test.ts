import assert from "node:assert/strict";
import test from "node:test";
import { assistantCapabilityInstruction } from "./assistantPrompt.js";

test("general Chat does not impose a conversational identity or style", () => {
  const instruction = assistantCapabilityInstruction("chat");
  assert.equal(instruction, "");
  assert.doesNotMatch(instruction, /conversational coding assistant/);
});

test("Coding has an implementation-first conversational profile", () => {
  const instruction = assistantCapabilityInstruction("coding");
  assert.match(instruction, /conversational coding assistant/);
  assert.match(instruction, /runnable implementations/);
  assert.match(instruction, /properly fenced code blocks/);
  assert.match(instruction, /conversational output only/);
});

test("Coding plus Reasoning composes both profiles without changing authority", () => {
  const instruction = assistantCapabilityInstruction("reasoning", "coding");
  assert.match(instruction, /conversational coding assistant/);
  assert.match(instruction, /private reasoning efficiently/);
  assert.match(instruction, /conversational output only/);
  assert.match(instruction, /do not claim to edit files/);
});
