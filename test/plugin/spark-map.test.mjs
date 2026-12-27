import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const read = name => readFile(new URL("../../" + name, import.meta.url), "utf8");
const dsh = await read("client/index.js");
const ag = await read("antigravity/panel.html");
const shared = src => src.match(/function sparkMap\(svg, opts\)[\s\S]*?(?=\/\/ End shared spark map)/)[0]
  .split(/\r?\n/).map(line => line.trim()).join("\n").trim();

test("双端内嵌同一份图谱和 Shiori 图标", () => {
  assert.equal(shared(ag), shared(dsh));
  const logo = src => src.match(/var SHIORI_ICON_URL = "([^"]+)";/)[1];
  assert.equal(logo(ag), logo(dsh));
});

test("图谱 56 张卡、33 个簇与长标题，不重叠，支持跨簇、平移、缩放和复位", () => {
  const map = vm.runInNewContext("(" + shared(ag) + ")");
  const svg = (tag, props, ...children) => ({ tag, props, children: children.flat().filter(Boolean) });
  const clusters = Array.from({ length: 33 }, (_, i) => ({ id: "group-" + i, name: "示例标题".repeat(6) + i }));
  const cards = Array.from({ length: 56 }, (_, i) => ({
    id: "id-" + i, cluster: clusters[i < 22 ? 0 : (i - 22) % 32 + 1].id,
    title: "很长的闪回标题".repeat(5) + i, manualLinks: i === 0 ? [{ target: "id-23" }] : [],
  }));
  const camera = {};
  let entered = null;
  const render = (focus, all = false) => map(svg, { cards, clusters, focus, all, camera, enter: id => { entered = id; } });
  function verify(result, count) {
    const groups = result.canvas.children.filter(c => c.tag === "g");
    assert.equal(groups.length, count);
    const [left, top, width, height] = result.canvas.props.viewBox.split(" ").map(Number);
    const boxes = [];
    for (const g of groups) {
      const [x, y] = g.props.transform.match(/-?\d+/g).map(Number);
      const r = g.children.find(c => c.tag === "circle").props.r;
      const label = g.children.at(-1);
      const half = Math.max(r, Array.from(label.children[0]).length * 6.5);
      const box = { l: x - half, r: x + half, t: y - r, b: y + label.props.y + 4 };
      assert.ok(box.l >= left && box.r <= left + width && box.t >= top && box.b <= top + height);
      assert.ok(boxes.every(p => p.r < box.l || box.r < p.l || p.b < box.t || box.b < p.t));
      boxes.push(box);
    }
    return groups;
  }
  const overview = render(null);
  verify(overview, 33)[0].props.onClick();
  assert.equal(entered, "group-0");
  const focus = render(clusters[0]);
  const groups = verify(focus, 23);
  groups.find(g => g.props["data-enter-cluster"]).props.onClick();
  assert.equal(entered, "group-2");
  verify(render(null, true), 56);
  const view = render(null);
  const props = view.canvas.props;
  let moved;
  const currentTarget = { getScreenCTM: () => ({ a: 2 }), setPointerCapture() {}, style: {}, setAttribute: (_, v) => { moved = v; } };
  const event = { pointerId: 1, button: 0, target: { closest: () => null }, currentTarget, clientX: 100, clientY: 100 };
  props.onPointerDown(event);
  props.onPointerMove({ ...event, clientX: 200 });
  props.onLostPointerCapture(event);
  assert.notEqual(moved, props.viewBox);
  assert.equal(render(null).canvas.props.viewBox, moved);
  view.zoomBy(1.25);
  assert.equal(render(null).percent, "125%");
  view.reset();
  assert.equal(render(null).canvas.props.viewBox, props.viewBox);
});
