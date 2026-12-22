#!/usr/bin/env python3
# Jarvis on Linux (PREVIEW): reads the window in front through the accessibility bus (AT-SPI). JSON out.
#   atspi.py elements MAX | atspi.py element-at X Y | atspi.py focused
# A window's title is never read; a password text's contents are never read.
import json, sys
try:
    import gi
    gi.require_version("Atspi", "2.0")
    from gi.repository import Atspi
except Exception:
    print(json.dumps({"error": "The accessibility bus is not available (python3-gi and gir1.2-atspi-2.0)."})); sys.exit(1)

INTERESTING = {"push button", "toggle button", "check box", "radio button", "text", "password text", "entry", "combo box", "link", "menu item", "label", "page tab", "spin button", "slider"}

def describe(a, app):
    role = a.get_role_name()
    if role in ("frame", "window", "dialog"):
        return None
    try:
        ext = a.get_extents(Atspi.CoordType.SCREEN)
    except Exception:
        return None
    if ext.width < 2 or ext.height < 2:
        return None
    d = {"role": role, "label": (a.get_name() or "")[:80], "x": ext.x, "y": ext.y, "w": ext.width, "h": ext.height, "app": app}
    if role == "password text":
        d["secure"] = True
    elif role in ("text", "entry"):
        try:
            t = a.get_text_iface()
            if t:
                d["value"] = t.get_text(0, min(t.get_character_count(), 200))
        except Exception:
            pass
    if a.get_state_set().contains(Atspi.StateType.FOCUSED):
        d["focused"] = True
    return d

def active_window():
    desk = Atspi.get_desktop(0)
    for i in range(desk.get_child_count()):
        app = desk.get_child_at_index(i)
        for j in range(app.get_child_count()):
            w = app.get_child_at_index(j)
            if w and w.get_state_set().contains(Atspi.StateType.ACTIVE):
                return app.get_name(), w
    return None, None

def walk(w, limit):
    queue = [w] if w else []
    seen = 0
    while queue and seen < limit:
        a = queue.pop(0)
        seen += 1
        yield a
        for k in range(min(a.get_child_count(), 200)):
            c = a.get_child_at_index(k)
            if c:
                queue.append(c)

cmd = sys.argv[1] if len(sys.argv) > 1 else ""
app, w = active_window()
if cmd == "elements":
    mx = int(sys.argv[2]) if len(sys.argv) > 2 else 150
    out = []
    for a in walk(w, 5000):
        if len(out) >= mx:
            break
        if a.get_role_name() in INTERESTING:
            d = describe(a, app)
            if d and (d["label"] or d["role"] in ("text", "entry", "password text")):
                out.append(d)
    print(json.dumps({"elements": out}))
elif cmd == "focused":
    found = next((a for a in walk(w, 5000) if a.get_state_set().contains(Atspi.StateType.FOCUSED) and a.get_role_name() not in ("frame", "window")), None)
    if found:
        print(json.dumps({"role": found.get_role_name(), "label": (found.get_name() or "")[:80], "secure": found.get_role_name() == "password text", "app": app}))
    else:
        print(json.dumps({"role": "", "label": "", "secure": False, "app": app}))
elif cmd == "element-at":
    x, y = int(float(sys.argv[2])), int(float(sys.argv[3]))
    hit = w.get_component_iface().get_accessible_at_point(x, y, Atspi.CoordType.SCREEN) if w else None
    print(json.dumps({"element": describe(hit, app) if hit else None}))
else:
    print(json.dumps({"error": "unknown command"})); sys.exit(1)
