import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { formatDebugStats, orbitPose } from './debugStats.ts';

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

describe('formatDebugStats', () => {
  it('lists the camera pose and triangle counts', () => {
    const text = formatDebugStats({
      position: new THREE.Vector3(1, 2, 3),
      target: new THREE.Vector3(0, 0, 0),
      rotation: new THREE.Euler(0, 0, 0),
      terrainTriangles: 1234567,
      patches: 42,
      frameTriangles: 1300000,
      drawCalls: 77,
    });
    expect(text).toContain('pos    1.0, 2.0, 3.0 m');
    expect(text).toContain('1,234,567 (42 patches)');
    expect(text).toContain('frame 1,300,000');
  });
});
