# Effect library

Only reviewed effects belong here. The library can be empty. Examples and test fixtures exercise APIs and performance in isolation and stay out of the published collection.

## Review in a game scene

Use a representative gameplay camera, a moving character, targets and real occluders. Keep a matching recording with the effect disabled so existing animation and environmental reactions are easy to identify.

- **Art direction.** Watch a full play at normal speed. The silhouette, motion and color should communicate a distinct action. Check anticipation, contact and recovery where applicable. Keep the character and the action legible at peak brightness.
- **Spatial behavior.** Watch from the gameplay camera and a second angle. Check attachment, depth, occlusion and where the effect meets the target or surface. Confirm any through-wall cues are intentional.
- **Reuse.** Change the target, orientation or distance and replay without editing the implementation. Check simultaneous plays, interruption and cleanup.
- **Cost.** Record the device, resolution and concurrency. Compare draws, triangles and frame time against the same warmed scene without the effect. Check the intended scene budget.

Keep review footage and measurements outside version control. Include a short review summary with the change. After approval, add the standalone TypeScript source here and include it in the [offline gallery](../../tools/gallery).
