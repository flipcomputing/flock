# Flock XR API Documentation

## Overview

Flock XR is a creative coding platform for 3D development using Blockly and Babylon.js. This document describes the JavaScript API that's available when writing code in Flock.

## Core Functions

### Scene Management

#### `initialize()`

Initializes the Flock environment and sets up the 3D scene.

**Example:**

```javascript
await initialize();
```

#### `createEngine()`

Creates a new Babylon.js rendering engine.

#### `createScene()`

Creates a new 3D scene with default lighting and camera setup.

### Animation

#### `playAnimation(meshName, options)`

Plays an animation on a specified mesh.

**Parameters:**

- `meshName` (string): Name of the mesh to animate
- `options` (object): Animation configuration
  - `animationName` (string): Name of the animation to play
  - `loop` (boolean, default: false): Whether to loop the animation
  - `restart` (boolean, default: true): Whether to restart if already playing

**Example:**

```javascript
await playAnimation('character1', {
  animationName: 'walk',
  loop: true,
});
```

#### `switchAnimation(meshName, options)`

Switches to a different animation on a mesh.

**Parameters:**

- `meshName` (string): Name of the mesh
- `options` (object): Animation options
  - `animationName` (string): Name of the animation to switch to
  - `loop` (boolean, default: true): Whether to loop
  - `restart` (boolean, default: false): Whether to restart

**Example:**

```javascript
await switchAnimation('character1', {
  animationName: 'run',
});
```

#### `animateKeyFrames(meshName, options)`

Animates a property using keyframes.

**Parameters:**

- `meshName` (string): Name of the mesh to animate
- `options` (object): Animation configuration
  - `keyframes` (array): Array of keyframe objects with `duration` and `value`
  - `property` (string): Property to animate (e.g., "color", "alpha", "position")
  - `easing` (string, default: "Linear"): Easing function
  - `loop` (boolean, default: false): Whether to loop
  - `reverse` (boolean, default: false): Whether to reverse

**Example:**

```javascript
await animateKeyFrames('box1', {
  keyframes: [
    { duration: 0, value: '#FF0000' },
    { duration: 2, value: '#00FF00' },
  ],
  property: 'color',
  loop: true,
});
```

#### `glideTo(meshName, options)`

Smoothly moves a mesh to a new position.

**Parameters:**

- `meshName` (string): Name of the mesh to move
- `options` (object): Movement configuration
  - `x`, `y`, `z` (number, default: 0): Target position coordinates
  - `duration` (number, default: 1): Duration in seconds
  - `easing` (string, default: "Linear"): Easing function
  - `reverse` (boolean, default: false): Whether to reverse
  - `loop` (boolean, default: false): Whether to loop

**Example:**

```javascript
await glideTo('player', {
  x: 5,
  y: 0,
  z: 3,
  duration: 2,
  easing: 'SineEase',
});
```

#### `rotateAnim(meshName, options)`

Rotates a mesh with animation.

**Parameters:**

- `meshName` (string): Name of the mesh to rotate
- `options` (object): Rotation configuration
  - `x`, `y`, `z` (number, default: 0): Rotation angles in degrees, relative to the parent for a child mesh
  - `duration` (number, default: 1): Duration in seconds
  - `easing` (string, default: "Linear"): Easing function
  - `reverse` (boolean, default: false): Whether to reverse
  - `loop` (boolean, default: false): Whether to loop

**Example:**

```javascript
await rotateAnim('box1', {
  x: 90,
  y: 180,
  z: 0,
  duration: 1.5,
});
```

#### `animateProperty(meshName, options)`

Animates a specific property of a mesh.

**Parameters:**

- `meshName` (string): Name of the mesh
- `options` (object): Animation configuration
  - `property` (string): Property to animate
  - `targetValue` (any): Target value for the property
  - `duration` (number, default: 1): Duration in seconds
  - `reverse` (boolean, default: false): Whether to reverse
  - `loop` (boolean, default: false): Whether to loop
  - `mode` (string, default: "AWAIT"): Animation mode

### Audio

#### `playSound(soundName, options)`

Plays a sound effect or music.

**Parameters:**

- `soundName` (string): Name of the sound file
- `options` (object): Sound configuration
  - `volume` (number, 0-1): Volume level
  - `loop` (boolean): Whether to loop the sound
  - `spatial` (boolean): Whether to use 3D spatial audio

#### `stopAllSounds()`

Stops all currently playing sounds.

### Models and Objects

#### `createCharacter(options)`

Creates a character model in the scene.

**Parameters:**

- `options` (object): Character configuration
  - `modelName` (string): Name of the character model file
  - `modelId` (string): Unique identifier for the character
  - `scale` (number, default: 1): Scale factor
  - `position` (object): World position {x, y, z}
  - `colors` (object): Color configuration for different parts

**Example:**

```javascript
const player = createCharacter({
  modelName: 'Character2.glb',
  modelId: 'player_unique_id',
  scale: 1,
  position: { x: 0, y: 0, z: 0 },
  colors: {
    hair: '#ffcc00',
    skin: '#f0d5b1',
    eyes: '#33cc00',
  },
});
```

#### `createObject(name, objectType, position, options)`

Creates an object in the scene.

#### `createModel(name, modelPath, position, options)`

Loads and creates a custom 3D model.

### Shapes

#### `createBox(name, color, width, height, depth, position)`

Creates a box geometry.

**Parameters:**

- `name` (string): Unique identifier
- `color` (string): Hex color value
- `width`, `height`, `depth` (number): Dimensions
- `position` (array): Position [x, y, z]

**Example:**

```javascript
const box1 = createBox('myBox', '#ff0000', 2, 2, 2, [0, 1, 0]);
```

#### `createSphere(name, options)`

Creates a sphere geometry.

#### `createCylinder(name, options)`

Creates a cylinder geometry.

#### `createCapsule(name, options)`

Creates a capsule geometry.

#### `createWedge(name, options)`

Creates a wedge (triangular prism) geometry.

**Options:**

- `width`, `height`, `depth` (number): Bounding size
- `axis` (`'X'` | `'Z'`): The axis `peak` moves the ridge along. The ridge itself extends along the other horizontal axis, so `axis: 'X'` gives a ridge running along Z
- `peak` (number, 0-1): Where the ridge sits on that axis — 0 or 1 for a ramp, 0.5 for a roof
- `color` (string), `position` (array), `alpha` (number)

#### `createFreeform(name, options)`

Creates a closed shape from a list of points and the faces that join them.

**Options:**

- `vertices` (array): Points, each a `Vector3` or `[x, y, z]`, relative to the shape's position
- `faces` (array): Each face is a list of indices into `vertices`, clockwise seen from outside. Every edge must be shared by exactly two faces. Defaults to a box joining 8 points in this order: the bottom corners (-x -z, +x -z, +x +z, -x +z), then the top corners in the same order. Points and faces that don't make a closed shape give a 1 × 1 × 1 cube
- `rounding` (string): `"none"` (default) keeps the flat faces, `"edges"` rounds the edges and corners and keeps the faces flat, and `"smooth"` makes a smooth surface that sits inside the points
- `radius` (number): How far in from each edge `"edges"` rounds, at most 40% of the shorter edge at each corner. Defaults to 0.1; 0 turns the rounding off
- A rounded shape is kept to 3,000 triangles: a bigger one is smoothed less, or rounds its edges more simply, until it fits
- Its physics shape is a box fitted to the surface it draws, turned to lie along the shape when that is clearly tighter. `setPhysicsShape` replaces it
- `color` (string), `position` (array), `alpha` (number)

#### `createDonut(name, options)`

Creates a donut (torus) geometry.

**Options:**

- `diameter` (number): Outside diameter
- `innerDiameter` (number): Diameter of the hole. Used only when `thickness` is not given
- `thickness` (number): Diameter of the tube, so `innerDiameter` is `diameter - 2 * thickness` and the donut is `thickness` tall. Clamped to at most half of `diameter`, where the hole closes
- `tessellation` (number): Sides around the ring — 3 gives a triangle, 24 looks smooth
- `color` (string), `position` (array), `alpha` (number)

#### `createRing(name, options)`

Creates a flat-edged ring, like a washer or a short pipe.

**Options:**

- `diameter` (number): Outside diameter
- `innerDiameter` (number): Diameter of the hole. Used only when `thickness` is not given
- `thickness` (number): Width of the wall, so `innerDiameter` is `diameter - 2 * thickness`. Clamped to at most 90% of the radius so the hole stays open
- `height` (number): Height of the ring
- `tessellation` (number): Sides around the ring — 6 gives a hex nut, 24 looks smooth
- `color` (string), `position` (array), `alpha` (number)

#### `createPlane(name, options)`

Creates a plane geometry.

### Materials and Effects

#### `setAlpha(meshName, alpha)`

Sets the transparency of a mesh.

**Parameters:**

- `meshName` (string): Name of the mesh
- `alpha` (number, 0-1): Transparency value (0 = transparent, 1 = opaque)

**Example:**

```javascript
await setAlpha('box1', 0.75);
```

#### `changeColor(meshName, color)`

Changes the color of a mesh.

#### `highlight(meshName, options)`

Adds a highlight effect to a mesh.

#### `glow(meshName, options)`

Adds a glow effect to a mesh.

#### `tint(meshName, options)`

Applies a color tint to a mesh.

#### `clearEffects(meshName)`

Removes all visual effects from a mesh.

### Movement and Transform

#### `moveTo(meshName, { target, side })`

Moves a mesh to another mesh instantly, lining up their anchors.

**Parameters:**

- `meshName` (string): Name of the mesh to move
- `target` (string): Name of the mesh to move to
- `side` (string, optional): `'on_top'`, `'under'`, `'left'`, `'right'`, `'front'` or `'behind'` places the mesh against that side of the target's bounding box instead, centred on it. Sides are the target's own, following its rotation: front is its local -z, the way Flock models face, so its left is local +x.
- `offsetX`, `offsetY`, `offsetZ` (number, optional): Added after placing, along the target's rotated axes. The target's scale doesn't change the distance.

#### `moveForward(meshName, distance)`

Moves a mesh forward by a specified distance.

**Parameters:**

- `meshName` (string): Name of the mesh to move
- `distance` (number): Distance to move forward

#### `rotate(meshName, x, y, z)`

Rotates a mesh instantly.

**Parameters:**

- `meshName` (string): Name of the mesh
- `x`, `y`, `z` (number): Rotation values

#### `rotateTo(meshName, x, y, z)`

Rotates a mesh to a specific 3D rotation instantly. For a child mesh the angles are relative to its parent, as with `rotateAnim`; members of a group use world angles.

#### `scale(meshName, scaling, options)`

Scales a mesh.

#### `setPivot(meshName, { x, y, z })`

Sets the point a mesh rotates around. The mesh stays where it is and positions keep their meaning. Each axis is `'MIN'`, `'CENTER'`, `'MAX'` or a number offset from the centre; the default is the centre.

#### `setAnchor(meshName, { x, y, z })`

Sets the point a mesh's position refers to, for positioning, gliding and reading its position. Keyframe scaling animations also grow and shrink about it. The mesh stays where it is; set its position afterwards to put the new anchor somewhere. Axes take the same values as `setPivot`; the default is centre X/Z and base Y.

#### `mirror(sourceMeshName, options)`

Adds a mirrored copy of a mesh, reflected across a plane across one axis of the about mesh (world axes without one). The copy is its own object, with its own name, events and colour. Returns the copy's name. Animated characters are not mirrored.

**Parameters:**

- `sourceMeshName` (string): Name of the mesh to mirror
- `options.mirrorId` (string): Name for the copy
- `options.axis` (string): `'x'`, `'y'` or `'z'`
- `options.aboutMeshName` (string, optional): The plane passes through this mesh's centre and turns with it; without it, the plane passes through the origin. If this mesh is inside the source group it is left out of the copy.
- `options.callback` (function, optional): Runs with the copy's name once it is ready

### Physics

#### `setPhysics(meshName, physicsType)`

Applies physics properties to a mesh.

**Parameters:**

- `meshName` (string): Name of the mesh
- `physicsType` (string): Type of physics ("DYNAMIC", "FLOATING", "STATIC", "KINEMATIC")

Note: hollow rings and donuts made `DYNAMIC` use a segmented container shape so the hole stays open (a convex hull would fill it in and a triangle mesh is static-only).

**Example:**

```javascript
await setPhysics('player', 'DYNAMIC');
```

#### `applyForce(meshName, force)`

Applies a force to a physics-enabled mesh as a one-shot impulse. Heavier objects (see `setMass`) need a larger force for the same motion.

#### `setMass(meshName, mass)`

Sets how heavy an object is. Default is 1. Stored on the object so it survives physics rebuilds. Clamped to a small positive minimum. Heavier objects need a larger force for the same motion and push lighter ones around.

**Example:**

```javascript
setMass('bowlingBall', 5);
```

### Scene Environment

#### `createGround(color, name)`

Creates a ground plane.

**Parameters:**

- `color` (string): Hex color for the ground
- `name` (string): Name identifier for the ground

**Example:**

```javascript
createGround('#ffffff', 'ground');
```

#### `setSky(color)`

Sets the skybox/environment color.

**Parameters:**

- `color` (string): Hex color for the sky

**Example:**

```javascript
setSky('#ffffff');
```

#### `lightIntensity(intensity)`

Adjusts the scene lighting intensity.

#### `setFog(options)`

Adds fog to the scene for atmospheric effects.

**Parameters:**

- `fogColorHex` (string): Fog color as a hex string.
- `fogMode` (string): Fog mode (`"NONE"`, `"LINEAR"`, `"EXP"`, `"EXP2"`).
- `fogDensity` (number, optional): Fog density. Defaults to `0.1`.
- `fogStart` (number, optional): Distance from the camera where fog begins. Defaults to `50`.
- `fogEnd` (number, optional): Distance from the camera where fog ends. Defaults to `100`.

**Example:**

```javascript
setFog({
  fogColorHex: '#ffffff',
  fogMode: 'LINEAR',
  fogDensity: 0.1,
  fogStart: 50,
  fogEnd: 100,
});
```

### Camera

#### `getCamera()`

Returns the active camera object.

**Example:**

```javascript
const camera = getCamera();
```

#### `cameraControl(enabled)`

Enables/disables camera controls.

#### `attachCamera(meshName, distance)`

Attaches the camera to follow a specific mesh.

**Parameters:**

- `meshName` (string): Name of the mesh to follow
- `distance` (number): Distance from the mesh

**Example:**

```javascript
await attachCamera('player', 7);
```

### UI

#### `printText(text, size, color)`

Displays text in the UI.

**Parameters:**

- `text` (string): Text to display
- `size` (number): Font size
- `color` (string): Hex color

**Example:**

```javascript
printText('🌈 Hello', 30, '#000080');
```

#### `buttonControls(type, enabled, color)`

Creates button controls for user interaction.

**Parameters:**

- `type` (string): Type of controls (e.g., "ARROWS")
- `enabled` (boolean): Whether controls are enabled
- `color` (string): Hex color for the buttons

**Example:**

```javascript
buttonControls('ARROWS', true, '#cc33cc');
```

#### `say(meshName, text, duration)`

Displays speech bubble text above a mesh.

#### `UIText(text, options)`

Creates UI text elements.

#### `UIButton(text, callback, options)`

Creates interactive UI buttons.

### Utility Functions

#### `wait(duration)`

Pauses execution for a specified time.

**Parameters:**

- `duration` (number): Wait time in seconds

**Example:**

```javascript
await wait(0.1);
```

#### `randomInteger(min, max)`

Returns a random integer between min and max.

**Example:**

```javascript
const random = randomInteger(1, 5);
```

#### `randomColour()`

Returns a random hex color.

**Example:**

```javascript
const color = randomColour();
```

#### `keyPressed(key)`

Checks if a specific key is currently pressed.

**Parameters:**

- `key` (string): Key to check (e.g., "w", "a", "s", "d")

**Example:**

```javascript
if (keyPressed('w')) {
  // Move forward
}
```

#### `actionPressed(action)`

Checks if a movement or action input is active across keyboard, touch, or XR controllers using a platform-neutral action name.

**Parameters:**

- `action` (string): One of `FORWARD`, `BACKWARD`, `LEFT`, `RIGHT`, `BUTTON1`, `BUTTON2`, `BUTTON3`, or `BUTTON4`.

The four action buttons use the same 2×2 spatial layout across the on-screen controls, keyboard shortcuts, conventional gamepads, and Meta Quest controllers:

| Position     | Action    | On-screen | Keyboard   | Gamepad | Meta Quest |
| ------------ | --------- | --------- | ---------- | ------- | ---------- |
| Top-left     | `BUTTON1` | Button 1  | R or 1     | Y       | Left Y     |
| Top-right    | `BUTTON2` | Button 2  | E or 2     | B       | Right B    |
| Bottom-left  | `BUTTON3` | Button 3  | F or 3     | X       | Left X     |
| Bottom-right | `BUTTON4` | Button 4  | Space or 4 | A       | Right A    |

**Example:**

```javascript
if (actionPressed('FORWARD')) {
  // Move forward regardless of whether the player is using W, Z, touch, or XR input
}
```

#### `whenActionEvent(action, callback, isReleased = false)`

Run a callback when the chosen action is pressed or released across keyboard, touch, or XR sources.

**Parameters:**

- `action` (string): One of `FORWARD`, `BACKWARD`, `LEFT`, `RIGHT`, `BUTTON1`, `BUTTON2`, `BUTTON3`, or `BUTTON4`.
- `callback` (function): Function to run when the action triggers.
- `isReleased` (boolean, optional): Set to `true` to fire on release instead of press.

**Example:**

```javascript
whenActionEvent('BUTTON1', async () => {
  // Respond to R/1, on-screen button 1, or the left Meta Quest Y button
});
```

#### `getProperty(meshName, propertyName)`

Gets a property value from a mesh.

Position properties use these coordinate semantics:

- For meshes, `POSITION_X`, `POSITION_Y`, and `POSITION_Z` report the mesh anchor/base position (Y defaults to the mesh base/min Y), not raw absolute origin.
- For `__active_camera__` and `__main_light__`, position properties report absolute world position.

### Events and Control Flow

#### `forever(callback)`

Runs a function in an infinite loop.

**Parameters:**

- `callback` (function): Function to execute repeatedly

**Example:**

```javascript
forever(async () => {
  if (keyPressed('w')) {
    moveForward('player', 3);
    await switchAnimation('player', { animationName: 'Walk' });
  } else {
    await switchAnimation('player', { animationName: 'Idle' });
  }
});
```

#### `onEvent(eventName, handler)`

Registers an event handler.

#### `broadcastEvent(eventName, data)`

Broadcasts a custom event.

#### `onTrigger(meshName, callback)`

Sets up collision/trigger detection for a mesh.

`trigger` is `'OnPickTrigger'` (clicked), `'OnPickDownTrigger'` (interact start) or `'OnPickUpTrigger'` (interact end). Any other trigger is reported as an error and nothing is registered.

`callback` can be a list of functions. Each trigger runs the next one in the list, wrapping back to the first after the last. With the default `mode: 'wait'`, triggers are ignored until the current function has finished. Each mesh keeps its own place in the list, even when the handler was registered on a tag or group.

```javascript
onTrigger(door, {
  trigger: 'OnPickTrigger',
  callback: [
    async () => await rotateTo(door, { x: 0, y: 90, z: 0 }),
    async () => await rotateTo(door, { x: 0, y: 0, z: 0 }),
  ],
});
```

#### `createTag(tagName)`

Creates a tag and returns its name, which has a numeric suffix if `tagName` is already used by an object. Calling it again with the same `tagName` returns the same tag. Pass a tag to `onTrigger` or `onIntersect` in place of a mesh name to respond to every mesh with that tag, including meshes tagged later and copies of tagged meshes.

The callback receives the names of the actual meshes involved, never the tag. `onTrigger` passes the clicked mesh. `onIntersect(first, second, …)` passes `(firstMesh, secondMesh)` in the same order as the arguments, so `onIntersect(ball, ring, …)` gives the ball and then the ring that was hit.

#### `tagObject(meshNames, tag)`

Gives each mesh in a list a tag. A single mesh name works too. Copies made with `cloneMesh` keep their source's tags; mirrored copies do not.

#### `getObjectsWithTag(tag)`

Returns the names of all meshes with the tag, in creation order.

#### `getClonesOf(meshName)`

Returns the names of all copies made with `cloneMesh` from the mesh or from its copies, in creation order. The mesh itself and mirrored copies are not included. Returns an empty list if the mesh doesn't exist yet.

**Example:**

```javascript
const ring = createTag('ring');
await tagObject([bigRing, smallRing], ring);
onTrigger(ring, {
  trigger: 'OnPickTrigger',
  callback: async (picked) => await changeColor(picked, { color: '#ff0000' }),
});
```

### micro:bit

#### `addMicrobit(variableName, channel)`

Registers a micro:bit variable and sets its radio channel.

**Parameters:**

- `variableName` (string): Name that identifies this micro:bit in the project
- `channel` (number, default: 1): Radio channel, an integer from 0 to 255

#### `onMicrobitEvent(variableName, eventChar, callback)`

Registers a handler for a micro:bit input event (buttons, pins, gestures) from the named device.

#### `microbitShowImage(deviceName, pattern)`

Shows a 5×5 image on a micro:bit's LED display. The micro:bit must be connected over USB — sending to an unplugged device does nothing.

**Parameters:**

- `deviceName` (string): The micro:bit variable to send to, or `""` for every USB-connected micro:bit
- `pattern` (string): 25 brightness digits (`0`–`9`), one per LED, row-major from the top-left. The show-image block sends only `0` (off) and `9` (on)

**Example:**

```javascript
// A sun on every plugged-in micro:bit
microbitShowImage('', '9090909990999990999090909');
```

## Examples

For a complete working example, see [example.html](example.html) in the repository, which demonstrates a full Flock XR application with character movement, physics, and camera controls.

### Basic Scene Setup

```javascript
setSky('#ffffff');
createGround('#ffffff', 'ground');
printText('🌈 Hello', 30, '#000080');
buttonControls('ARROWS', true, '#cc33cc');

const player = createCharacter({
  modelName: 'Character2.glb',
  modelId: 'player_unique_id',
  scale: 1,
  position: { x: 0, y: 0, z: 0 },
});

await setPhysics(player, 'DYNAMIC');
await attachCamera(player, 7);
```

### Interactive Game Loop

```javascript
forever(async () => {
  if (keyPressed('w')) {
    moveForward('player', 3);
    await switchAnimation('player', { animationName: 'Walk' });
  } else if (keyPressed('s')) {
    moveForward('player', -3);
    await switchAnimation('player', { animationName: 'Walk' });
  } else {
    await switchAnimation('player', { animationName: 'Idle' });
  }
});
```

### Animation Examples

```javascript
// Keyframe animation
await animateKeyFrames('box1', {
  keyframes: [
    { duration: 0, value: '#FF0000' },
    { duration: 2, value: '#00FF00' },
    { duration: 4, value: '#0000FF' },
  ],
  property: 'color',
  loop: true,
});

// Smooth movement
await glideTo('player', {
  x: 10,
  y: 0,
  z: 5,
  duration: 3,
  easing: 'SineEase',
});
```

## Constants and Configuration

### Character Types

- `"Character1"`, `"Character2"`, `"Character3"`, `"Character4"`
- `"Cat"`, `"Monkey"`, `"Person"`

### Physics Types

- `"DYNAMIC"` - Object affected by forces and gravity
- `"FLOATING"` - Like `"DYNAMIC"` but without gravity; moved objects stop when the keys are released
- `"STATIC"` - Fixed object that doesn't move
- `"KINEMATIC"` - Object that can be moved but isn't affected by forces

### Easing Functions

- `"Linear"`, `"SineEase"`, `"CubicEase"`, `"QuadraticEase"`
- `"ExponentialEase"`, `"BounceEase"`, `"ElasticEase"`, `"BackEase"`

### Key Codes

- Movement keys: `"w"`, `"a"`, `"s"`, `"d"`
- Special keys: `" "` (space), `"ANY"`, `"NONE"`

## Error Handling

Most Flock functions are asynchronous and should be awaited. If a mesh or resource is not found, functions will typically fail silently or log warnings to the console.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for guidelines on contributing to Flock XR.
