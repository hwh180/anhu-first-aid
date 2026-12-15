import { buildScene as buildBrand } from './scene-01-brand.js';
import { buildScene as buildProblem } from './scene-02-problem.js?v=20261215i';
import { buildScene as buildKnowledge } from './scene-04-knowledge.js';
import { buildScene as buildNavigation } from './scene-05-navigation.js';
import { buildScene as buildCost } from './scene-06-cost.js';
import { buildScene as buildSummary } from './scene-07-summary.js';

/**
 * A scene module exports buildScene(context), returning the following object.
 * @typedef {object} Scene
 * @property {object} root - The Three.js group supplied as context.group.
 * @property {{position: [number, number, number], target: [number, number, number]}} cameraPose
 * @property {(timeline: object, options: {reducedMotion: boolean}) => void} enter - May set the `copyStart` label.
 * @property {(timeline: object, options: {reducedMotion: boolean}) => void} settle
 * @property {(options: {mobile: boolean}) => void} [resize]
 * @property {() => void} dispose
 */

/** @type {Readonly<Record<number, (context: {THREE: object, group: object, mobile: boolean}) => Scene>>} */
export const SCENE_BUILDERS = Object.freeze({
  0: buildBrand,
  1: buildProblem,
  2: buildKnowledge,
  3: buildNavigation,
  4: buildCost,
  5: buildSummary
});
