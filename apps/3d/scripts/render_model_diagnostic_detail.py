"""Render matching local views of an opened model without saving the blend."""
import argparse
import json
from pathlib import Path
import sys

import bpy
from mathutils import Vector


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--centre',type=float,nargs=3,required=True)
    p.add_argument('--span',type=float,default=140)
    p.add_argument('--directory',type=Path,required=True)
    p.add_argument('--label',required=True)
    p.add_argument('--hide-supplement',action='store_true',
                   help='Render the candidate base only, without its new default-state structure collection')
    args=p.parse_args(sys.argv[sys.argv.index('--')+1:])
    args.directory.mkdir(parents=True,exist_ok=True)
    hidden=[]
    if args.hide_supplement:
        for collection in bpy.data.collections:
            if collection.name.endswith('verified_blueprint_initial_structure'):
                collection.hide_render=True;hidden.append(collection.name)
        if not hidden:raise ValueError('No supplemental structure collection to hide')
    scene=bpy.context.scene
    scene.render.engine='BLENDER_WORKBENCH';scene.render.resolution_x=1600;scene.render.resolution_y=1200
    scene.render.resolution_percentage=100;scene.render.image_settings.file_format='PNG'
    scene.display.shading.color_type='TEXTURE';scene.display.shading.show_shadows=True
    scene.display.shading.show_cavity=True;scene.display.shading.show_backface_culling=False
    centre=Vector(args.centre);outputs=[]
    for label,direction in [('top',Vector((0,0,1))),('oblique',Vector((.6,-.9,1.2)).normalized())]:
        camera=bpy.data.cameras.new('Read-only model diagnostic '+label)
        obj=bpy.data.objects.new(camera.name,camera);scene.collection.objects.link(obj)
        camera.type='ORTHO';camera.ortho_scale=args.span;camera.clip_end=20000
        obj.location=centre+direction*args.span*3
        obj.rotation_euler=(centre-obj.location).to_track_quat('-Z','Y').to_euler()
        scene.camera=obj;target=args.directory/(args.label+'-'+label+'.png')
        scene.render.filepath=str(target);bpy.ops.render.render(write_still=True);outputs.append(str(target))
    (args.directory/(args.label+'-render-report.json')).write_text(json.dumps(dict(
        blend_opened=bpy.data.filepath,blend_saved=False,centre_m=args.centre,
        supplemental_collections_temporarily_hidden=hidden,
        orthographic_span_m=args.span,outputs=outputs),ensure_ascii=False,indent=2),encoding='utf-8')
    print('READ_ONLY_MODEL_DETAIL_RENDERED',outputs,flush=True)


if __name__=='__main__':main()
