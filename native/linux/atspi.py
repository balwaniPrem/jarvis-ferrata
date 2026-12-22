#!/usr/bin/env python3
# Jarvis on Linux (PREVIEW): reads the window in front through the accessibility bus (AT-SPI). JSON out.
#   atspi.py elements MAX | atspi.py element-at X Y | atspi.py focused
#   atspi.py target NAME | atspi.py window-elements PID MAX | atspi.py press | atspi.py set   (press and set: JSON on
#   standard input) work in an application's window whether or not it is in front.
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

def app_window(match):
    # Jarvis's own windows, and zenity, which draws its confirm window, are never worked in.
    desk = Atspi.get_desktop(0)
    for i in range(desk.get_child_count()):
        a = desk.get_child_at_index(i)
        if not a or (a.get_name() or "").lower().startswith(("jarvis", "zenity")) or not match(a):
            continue
        for j in range(a.get_child_count()):
            w = a.get_child_at_index(j)
            if w and w.get_state_set().contains(Atspi.StateType.SHOWING):
                return a, w
        return a, None
    return None, None

def same_element(q):
    a, w = app_window(lambda x: x.get_process_id() == int(q["pid"]))
    el = w
    for part in str(q["path"]).split("."):
        el = el.get_child_at_index(int(part)) if el and int(part) < el.get_child_count() else None
    d = describe(el, "") if el else None
    if not d or d["role"] != q["role"] or d["label"] != q["label"]:
        raise RuntimeError("The window changed since Jarvis looked, so nothing was done.")
    return el

cmd = sys.argv[1] if len(sys.argv) > 1 else ""
app, w = active_window() if cmd in ("elements", "focused", "element-at") else (None, None)
if cmd == "target":
    want = sys.argv[2].lower()
    a, win = app_window(lambda x: (x.get_name() or "").lower() == want or (x.get_name() or "").lower().endswith(" " + want))
    if not a:
        print(json.dumps({"app": None}))
    else:
        o = {"app": a.get_name(), "pid": a.get_process_id(), "window": 1 if win else None, "inFront": bool(win and win.get_state_set().contains(Atspi.StateType.ACTIVE))}
        if win:
            e = win.get_extents(Atspi.CoordType.SCREEN)
            o["frame"] = {"x": e.x, "y": e.y, "w": e.width, "h": e.height}
        print(json.dumps(o))
elif cmd == "window-elements":
    a, win = app_window(lambda x: x.get_process_id() == int(sys.argv[2]))
    mx, out, queue, seen = int(sys.argv[3]), [], [(win, "")] if win else [], 0
    while queue and len(out) < mx and seen < 5000:
        el, path = queue.pop(0)
        seen += 1
        if path and el.get_role_name() in INTERESTING:
            d = describe(el, a.get_name())
            if d and (d["label"] or d["role"] in ("text", "entry", "password text")):
                d["path"] = path
                out.append(d)
        for k in range(min(el.get_child_count(), 200)):
            c = el.get_child_at_index(k)
            if c:
                queue.append((c, f"{path}.{k}" if path else str(k)))
    print(json.dumps({"elements": out}))
elif cmd in ("press", "set"):
    try:
        q = json.load(sys.stdin)
        el = same_element(q)
        if cmd == "press":
            act = el.get_action_iface()
            if not act or act.get_n_actions() < 1 or not act.do_action(0):
                raise RuntimeError("That control does not take a press in the background.")
        else:
            if el.get_role_name() == "password text" and not q.get("secure"):
                raise RuntimeError("That is a password field.")
            ed, t = el.get_editable_text_iface(), el.get_text_iface()
            if not ed:
                raise RuntimeError("That field does not take text in the background.")
            n = t.get_character_count() if t else 0
            text, how = str(q["text"]), q.get("how", "replace")
            if how == "replace":
                ok = ed.set_text_contents(text)
            else:
                ok = ed.insert_text(t.get_caret_offset() if how == "insert" and t else n, text, len(text.encode("utf-8")))
            if not ok:
                raise RuntimeError("That field did not take the text in the background.")
        print(json.dumps({"ok": True}))
    except Exception as e:
        print(json.dumps({"error": str(e)[:300]})); sys.exit(1)
elif cmd == "elements":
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
