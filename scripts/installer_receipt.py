"""Static view of a sanitized installer transaction report."""
from html import escape


def render_html(report):
    failed = report['failure'] is not None
    title = 'Installation could not finish' if failed else 'Installation status'
    restored = '<h2>Previous installation restored</h2>' if report['previousRestored'] else ''
    reason = f'<p>{escape(report["reason"])}</p>' if report['reason'] else ''
    next_step = f'<p>{escape(report["nextStep"])}</p>' if report['nextStep'] else ''
    step = '<p><strong>Step</strong> Startup check</p>' if report['step'] == 'startup-check' else ''
    undone = ''
    if report['state'] == 'rolled-back' and report['reversed']:
        count = report['reversed']
        undone = f'<p class="secondary">All {count} steps were undone.</p>'
    return f'''<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>{title}</title>
<style>
* {{box-sizing:border-box}} body {{margin:0;background:#f4f7f8;color:#17252e;font:16px system-ui,sans-serif}}
main {{width:min(680px,calc(100% - 32px));margin:8vh auto;background:#fff;border:1px solid #cfdde2;border-radius:16px;overflow:hidden}}
header {{padding:24px 32px;background:#132e3d;color:#fff}} article {{padding:28px 32px}}
h1,h2,p {{margin:0}} h1 {{font-size:1.65rem}} h2 {{font-size:1.1rem}} p {{line-height:1.55;margin-top:10px}}
.secondary {{color:#425761}} @media(max-width:420px) {{article,header {{padding-left:20px;padding-right:20px}}}}
</style><main><header><h1>{title}</h1></header><article>{restored}{reason}<p>{escape(report['message'])}</p>
{next_step}{step}{undone}</article></main></html>'''
