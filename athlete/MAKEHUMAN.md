# Footballer anatomy

## Source and rights

The model uses [MakeHuman 1.3.0](https://github.com/makehumancommunity/makehuman/tree/1f508f6083b2f823dab15de924b3bde72e08d77c) core geometry. The [release archive](https://codeload.github.com/makehumancommunity/makehuman/tar.gz/refs/tags/v1.3.0) used here has SHA-256 `23141fdc031fede3480a250432e5c8b386d1f8bbf8f397d5545595acd992a2dc`.

The [project licensing page](https://static.makehumancommunity.org/about/license.html), [release license §C](https://github.com/makehumancommunity/makehuman/blob/v1.3.0/LICENSE.md) and individual file headers identify the base mesh and targets as [CC0 1.0](https://github.com/makehumancommunity/makehuman/blob/v1.3.0/LICENSE.ASSETS.md). Credit goes to the MakeHuman team, original artist Manuel Bastioni and the rights holders listed in the source files. Only bundled core assets were used.

We ran the MakeHuman Python mesh loader and target engine offline. The desktop GUI was never launched. No MakeHuman software, UI art, external characters, downloaded skins or third-party models ship with the game. The extraction recipe below is original build documentation. Its tools are unnecessary at runtime.

## What appears in the game

The source [base.obj](https://github.com/makehumancommunity/makehuman/blob/v1.3.0/makehuman/data/3dobjs/base.obj) has SHA-256 `8e761e6624b8f54536409135d1636da63b32486a90d4897f84e121d144f6fb4c`. The five [macrodetail targets](https://github.com/makehumancommunity/makehuman/tree/v1.3.0/makehuman/data/targets/macrodetails) in the recipe produce a common adult athletic template. MakeHuman's middle age anchor is [25 years](https://github.com/makehumancommunity/makehuman/blob/v1.3.0/makehuman/apps/human.py). All players use that adult template. The same blend applies to everyone regardless of roster name or birthplace.

Only the following regions of the morphed body group are embedded in `anatomy.mjs`. Counts are triangles per source patch, before mirroring.

| Region | Near | Broadcast | Placement |
| --- | ---: | ---: | --- |
| Head, ears and neck | 1646 | 244 | Crown at roster height. Neck blends into the collar. |
| Arm through fingertips | 549 | 119 | Each outfield arm, centred at the elbow. Keepers wear full sleeves and gloves instead. |
| Upper shin, knee and exposed thigh | 189 | 79 | Both legs from inside socks to inside shorts. |

`geometry.mjs` reverses winding on the mirrored side and multiplies coordinates by roster height. `body.mjs` applies shoulder and leg scales and binds the limbs to the published joint chain. `head.mjs` applies roster jaw, brow and nose variation, facial colouring, hair and eyes. Clothes, boots, gloves, hair and surface detail are original procedural work. The trunk stays clothed. Both resolutions share bones, materials and atlas coordinates. Three.js switches at 32 metres with 12% hysteresis and camera zoom correction.

## Regeneration

Use an isolated temporary directory on Linux x86-64 with Python 3.12.3. Download the release archive as `mh.tar.gz` and the dependencies once, then run offline. Put the Python block below in `extract.py` next to the archive. From that directory run

```sh
python3 -m pip install --target libs numpy==2.6.0 fast-simplification==0.2.0
tar -xzf mh.tar.gz
cd makehuman-1.3.0/makehuman
PYTHONPATH="$PWD:$PWD/core:$PWD/lib:$PWD/shared:$PWD/apps:$PWD/../../libs" python3 ../../extract.py
sha256sum anatomy.mjs
```

The expected SHA-256 is `f9bd5e4a0c4d306cf90126c826bd30a2ee75411694ff8f1101cbc33fcd0386bd`. This was reproduced from a second clean extraction. Only the generated data module belongs in `athlete/`. Floating-point decimation can vary across platforms.

```python
import numpy as np
import wavefront, algos3d
mesh=wavefront.loadObjFile("data/3dobjs/base.obj")
for target,w in [('african-male-young',1/3),('asian-male-young',1/3),('caucasian-male-young',1/3),('universal-male-young-maxmuscle-averageweight',.65),('universal-male-young-averagemuscle-averageweight',.35)]:
    algos3d.loadTranslationTarget(mesh,'data/targets/macrodetails/'+target+'.target',w,update=0,calcNorm=0)
p=mesh.coord
body=mesh.fvert[mesh.getFacesForGroups(['body'])]
import fast_simplification as fs
import base64

def joint(name):
    return p[mesh.getVerticesForGroups(['joint-l-'+name])].mean(0)

def unit(v):
    return v / np.linalg.norm(v)

def export(name, coords, keep, count):
    quads = body[keep[body].all(1)]
    tris = np.vstack((quads[:,[0,1,2]],quads[:,[0,2,3]]))
    ids, inv = np.unique(tris, return_inverse=True)
    pts, faces = fs.simplify(coords[ids], inv.reshape(-1,3).astype('i'), target_count=count)
    pts = np.round(pts*100000).astype('i')
    # Remove folded pairs from collapsed eyelids, then compact the index.
    _, inverse, counts = np.unique(np.sort(faces,axis=1),axis=0,
                                  return_inverse=True,return_counts=True)
    faces = faces[counts[inverse] == 1]
    a,b,c = pts[faces].astype('int64').transpose(1,0,2)
    faces = faces[np.any(np.cross(b-a,c-a),axis=1)]
    ids, inv = np.unique(faces,return_inverse=True)
    pts, faces = pts[ids], inv.reshape(-1,3)
    print(name,len(pts),len(faces),pts.min(0),pts.max(0))
    assert np.abs(pts).max() < 32767
    values = np.concatenate((pts.ravel(),faces.ravel())).astype('<i2')
    data = base64.b64encode(values.tobytes()).decode()
    out.write(f"export const {name} = unpack({len(pts)},\n")
    for start in range(0,len(data),100):
        out.write("  '"+data[start:start+100]+"'" + (" +\n" if start+100<len(data) else ")\n"))

x,y,z = p.T
with open('anatomy.mjs','w') as out:
    out.write("""// MakeHuman 1.3.0 CC0 core derivatives. See MAKEHUMAN.md for regeneration.
// Local units are 1/100000 of stature relative to crown, elbow or knee.
function unpack(count, encoded) {
  const bytes = atob(encoded)
  const data = new Int16Array(bytes.length / 2)
  for (let i = 0; i < bytes.length; i += 2) {
    data[i / 2] = bytes.charCodeAt(i) | bytes.charCodeAt(i + 1) << 8
  }
  return { points: data.subarray(0, count * 3), triangles: data.subarray(count * 3) }
}

""")
    # Neck tapers into the shirt collar.
    neck = np.clip((7.1-y)/.72,0,1)
    head = np.stack([x*.061*(1-.34*neck), (y-9.1173)*.06,
                     (z-.53+.22*neck)*.059],axis=1)
    export('cranium',head,y>6.27,1650)
    export('distantCranium',head,y>6.27,246)
    # Rotate the elbow's two segments down and soften the elbow transition.
    elbow = joint('elbow')
    a = unit(joint('shoulder')-elbow)
    b = unit(elbow-joint('hand'))
    def straighten(up):
        side = unit(np.cross(up,[0,0,1]))
        return (p-elbow) @ np.stack([side,up,np.cross(side,up)]).T
    t = np.clip((p-elbow) @ unit(a+b) + .5,0,1)[:,None]
    arm = (straighten(a)*t + straighten(b)*(1-t)) * .057
    arm[:,0] += .016*np.clip(-arm[:,1]/.15,0,1)
    export('arm',arm,(x>2.03)&(y>0)&(arm[:,1]<.116),550)
    export('distantArm',arm,(x>2.03)&(y>0)&(arm[:,1]<.116),122)
    # Follow the upper/lower leg axes, with local knee as origin.
    knee = joint('knee')
    leg = (p-knee)*.057
    for anchor in ['upper-leg','ankle']:
        d = joint(anchor)-knee
        leg[:,[0,2]] -= (np.maximum((y-knee[1])/d[1],0)*.057)[:,None]*d[[0,2]]
    export('knee',leg,(x>0)&(x<2.8)&(leg[:,1]>-.052)&(leg[:,1]<.13),190)
    export('distantKnee',leg,(x>0)&(x<2.8)&(leg[:,1]>-.052)&(leg[:,1]<.13),80)
```
