"""Assemble the 本机中转 Figma plugin: python make_relay.py <runtime.js> <relay_src_dir> <out_dir>
e.g. from the Web2Figma folder: python tools/make_relay.py tools/plugin_runtime.js tools figma-plugin"""
import json, os, sys
rt, src, out = sys.argv[1:4]
os.makedirs(out, exist_ok=True)
# newline='\n' keeps LF line endings on Windows, so the output matches the shipped plugin byte for byte
code = open(rt, encoding='utf-8').read() + '\n' + open(os.path.join(src, 'relay_main.js'), encoding='utf-8').read()
open(os.path.join(out, 'code.js'), 'w', encoding='utf-8', newline='\n').write(code)
open(os.path.join(out, 'ui.html'), 'w', encoding='utf-8', newline='\n').write(open(os.path.join(src, 'ui.html'), encoding='utf-8').read())
manifest = {
    'name': 'Web2Figma',
    'id': 'w2f-local-relay',
    'api': '1.0.0',
    'main': 'code.js',
    'ui': 'ui.html',
    'editorType': ['figma'],
    'documentAccess': 'dynamic-page',
    'networkAccess': {
        'allowedDomains': ['none'],
        'devAllowedDomains': ['http://localhost:38765'],
    },
}
json.dump(manifest, open(os.path.join(out, 'manifest.json'), 'w', encoding='utf-8', newline='\n'), ensure_ascii=False, indent=2)
print('ok', out)
