"""Add an extract to the retained mesh buckets and publish a staged rebuild.

uv run --group terrain python tools/extend_map_region.py jiangxi
Existing IDs are retained/deduplicated. The live manifest changes only after a
successful rebuild; original extract and source receipts remain available.
"""
from pathlib import Path
import json
import re
import shutil
import subprocess
import sys

from import_map_structures import ROOT,CACHE,OUT,Buckets,REGIONS,extract,pbf_receipt,pbf_elements,converted


def main():
    region=sys.argv[1];pbf=extract(region);receipt=pbf_receipt(pbf,region)
    folder=CACHE/'build';area_file=folder/'areas.json';data=json.loads(area_file.read_text())
    if not any(a['name']==receipt['name'] for a in data['areas']):
        seen=set()
        for path in folder.glob('cell-*.ndjson'):
            seen.update(m.decode() for m in re.findall(rb'"id":"([^"]+)"',path.read_bytes()))
        buckets=Buckets.__new__(Buckets);buckets.folder=folder;buckets.files={};buckets.covered=set()
        count=0;statistics={'tagged':0,'levels-estimate':0,'default-estimate':0,'skipped':0}
        for element in pbf_elements(pbf):
            features,stats=converted([element],seen)
            for k,v in stats.items():statistics[k]+=v
            for feature in features:count+=buckets.add(feature)
        buckets.close()
        data['areas'].append({'name':receipt['name'],'kind':'region','origin':[0,0],'features':count,'statistics':statistics})
        area_file.write_text(json.dumps(data))
        print(f'Added {count:,} scenery features in view',flush=True)
    stage=CACHE/'expanded-structures'
    subprocess.run(['node','--max-old-space-size=8192',str(ROOT/'tools/build_map_structures.mjs'),str(folder),str(stage)],check=True,cwd=ROOT)
    for path in stage.glob('*.bin.gz'):
        target=OUT/path.name
        if not target.exists():shutil.copyfile(path,target)
    for name in ('ATTRIBUTION.md','manifest.json'):
        temp=OUT/(name+'.next');shutil.copyfile(stage/name,temp);temp.replace(OUT/name)
    source_file=OUT/'sources.json';sources=json.loads(source_file.read_text())
    if not any(e['name']==receipt['name'] for e in sources['exports']):sources['exports'].append(receipt)
    source_file.write_text(json.dumps(sources,indent=2)+'\n')
    print('Published expanded regional scenery',flush=True)


if __name__=='__main__':main()
