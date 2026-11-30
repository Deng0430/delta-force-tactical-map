"""Resolve effective source slots, including per-actor inherited overrides."""


def effective_material_paths(item,definitions,component_overrides):
    slots=[s.get('MaterialInterface') or 'None'
           for s in definitions['meshes'][item['mesh_id']]['material_slots']]
    overrides=item.get('source_material_overrides')
    if overrides is None:overrides=component_overrides.get((item['package'],item['component']),[])
    if not isinstance(overrides,list):raise ValueError('Effective source overrides must be slot-indexed')
    return tuple((overrides[i] if i<len(overrides) and overrides[i] not in (None,'','None') else path).split('.')[0]
                 for i,path in enumerate(slots))
