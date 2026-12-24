import assert from "node:assert/strict";
import test from "node:test";
import {time} from "../dist/main.js";
test("playback clock",()=>assert.equal(time(125.8),"2:05"));
