import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  cameraPose,
  formatDebugStats,
  jumpCommand,
  orbitPose,
  orbitPosition,
} from './debugStats.ts';

describe('orbitPose', () => {
  const target = new THREE.Vector3(10, 0, 20);

  it('is top-down with azimuth 0 straight above the target', () => {
    const pose = orbitPose(new THREE.Vector3(10, 500, 20), target);
    expect(pose.tilt).toBeCloseTo(0);
    expect(pose.distance).toBeCloseTo(500);
  });

  it('looks north (azimuth 0) from the south, east (90) from the west', () => {
    expect(orbitPose(new THREE.Vector3(10, 100, 120), target).azimuth).toBeCloseTo(0);

    expect(orbitPose(new THREE.Vector3(110, 100, 20), target).azimuth).toBeCloseTo(90);
  });

  it('reports 45 degrees of tilt at equal height and ground distance', () => {
    expect(orbitPose(new THREE.Vector3(10, 100, 120), target).tilt).toBeCloseTo(45);
  });
});

describe('orbitPosition', () => {
  it('puts the camera back where orbitPose read it', () => {
    const target = new THREE.Vector3(-120.5, 33, 4096);
    const position = new THREE.Vector3(300, 900, 3500);
    const back = orbitPosition(cameraPose(position, target));
    expect(back.distanceTo(position)).toBeLessThan(0.1);
  });

  it('sits straight above the target at tilt 0', () => {
    const p = orbitPosition({ target: [1, 2, 3], azimuth: 77, tilt: 0, distance: 50 });
    expect(p.x).toBeCloseTo(1);
    expect(p.y).toBeCloseTo(52);
    expect(p.z).toBeCloseTo(3);
  });
});

describe('jumpCommand', () => {
  it('is a pasteable console call', () => {
    expect(jumpCommand({ target: [1, 2, 3], azimuth: 4, tilt: 5, distance: 6 })).toBe(
      '__map.jump({"target":[1,2,3],"azimuth":4,"tilt":5,"distance":6})',
    );
  });
});

describe('formatDebugStats', () => {
  it('lists the camera pose and triangle counts', () => {
    const text = formatDebugStats({
      position: new THREE.Vector3(1, 2, 3),
      target: new THREE.Vector3(0, 0, 0),
      rotation: new THREE.Euler(0, 0, 0),
      pose: { target: [0, 0, 0], azimuth: 0, tilt: 0, distance: 3.74 },
      terrainTriangles: 1234567,
      patches: 42,
      frameTriangles: 1300000,
      drawCalls: 77,
    });
    expect(text).toContain('pos    1.0, 2.0, 3.0 m');
    expect(text).toContain('1,234,567 (42 patches)');
    expect(text).toContain('frame 1,300,000');
    expect(text).toContain('jump   __map.jump({"target":[0,0,0]');
  });
});
