---
layout: home
title: PV – WebGL protein structure viewer for the web
titleTemplate: false
head:
  - - meta
    - name: google-site-verification
      content: FMD1Xm3-oKTFEwyTBvKTIyfEH-vQwZTIdkn1f07LbHU

hero:
  name: PV
  text: The Protein Viewer
  actions:
    - theme: brand
      text: Live demo
      link: https://awaterho.github.io/pv/demo/
      target: _self
    - theme: alt
      text: Get started
      link: /guide/getting-started
    - theme: alt
      text: API reference
      link: /api/viewer
    - theme: alt
      text: Samples
      link: /samples/
    - theme: alt
      text: Source code
      link: https://github.com/awaterho/pv
      target: _self

features:
  - title: Fast and small
    details: One script, one dependency (gl-matrix). Millions of atoms load trace-only, and large structures switch to lower detail by themselves.
  - title: Many render styles
    details: Cartoon, tube, trace, lines, points, spheres, balls and sticks, licorice and molecular surfaces, with order-independent transparency.
  - title: Made for structural biology
    details: mmCIF with biological assemblies, auth and label numbering, glycans as 3D-SNFG symbols, nucleic-acid bases as filled rings.
  - title: Easy to embed
    details: A few lines put a structure on a page. Picking, hover and selection highlighting, and your own meshes and labels are built in.
---

## Used in SWISS-MODEL

PV is the 3D structure viewer used throughout [SWISS-MODEL](https://swissmodel.expasy.org), the protein structure homology-modelling server, where it shows models, templates and structures to researchers every day.
