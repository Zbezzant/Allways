/**
  @author David Piegza

  Implements a simple graph drawing with force-directed placement in 2D and 3D.

  It uses the force-directed-layout implemented in:
  https://github.com/davidpiegza/Graph-Visualization/blob/master/layouts/force-directed-layout.js

  Drawing is done with Three.js: http://github.com/mrdoob/three.js

  To use this drawing, include the graph-min.js file and create a SimpleGraph object:

  <!DOCTYPE html>
  <html>
    <head>
      <title>Graph Visualization</title>
      <script type="text/javascript" src="path/to/graph-min.js"></script>
    </head>
    <body onload="new Drawing.SimpleGraph({layout: '3d', showStats: true, showInfo: true})">
    </bod>
  </html>

  Parameters:
  options = {
    layout: "2d" or "3d"

    showStats: <bool>, displays FPS box
    showInfo: <bool>, displays some info on the graph and layout
              The info box is created as <div id="graph-info">, it must be
              styled and positioned with CSS.


    selection: <bool>, enables selection of nodes on mouse over (it displays some info
               when the showInfo flag is set)


    limit: <int>, maximum number of nodes

  }


  Feel free to contribute a new drawing!

 */

var Drawing = Drawing || {};


Drawing.SimpleGraph = function(options) {
  options = options || {};

  this.layout = options.layout || "2d";
  this.layout_options = options.graphLayout || {};
  this.show_stats = options.showStats || false;
  this.show_info = options.showInfo || false;
  this.show_labels = options.showLabels || true;
  this.selection = options.selection || false;
  this.limit = options.limit || 10;
  this.label_font_family = options.labelFontFamily || "'OpenDyslexic', 'OpenDyslexic-Regular', 'OpenDyslexicAlta', Arial, sans-serif";
  this.label_font_size = options.labelFontSize || "40pt";

  var camera, controls, scene, renderer, interaction, geometry, object_selection;
  var stats;
  var info_text = {};
  var graph = new GRAPHVIS.Graph({limit: options.limit});
  var nextNodeId = 9999; // start high to avoid collisions with createGraph()
  var editingNode = null;

  var geometries = [];

  // ---- Feature state -------------------------------------------------------
  // Registry of every node ever created (req 1). Also referenced by each node
  // as node.data.allNodes so every node holds "a list of all nodes ever created".
  var allNodesEver = [];
  // Insertion-ordered list used to render the checking queue.
  var queueOrder = [];
  // Tracks all edge line objects so connections can be removed later (req 7).
  var edgeObjects = []; // { source, target, line, geo }
  // When true, the force-directed layout is paused (req 3 "freeze physics").
  var physicsFrozen = false;
  // Active "checking against" session, or null when idle.
  var checking = null;
  // Simple vector tween used for quick camera / node travel transitions.
  var activeTween = null;
  var lastFrameTime = Date.now();

  // ---- Categories ----------------------------------------------------------
  // Up to 10 user-created categories; a node belongs to exactly one and its
  // colour is driven entirely by that category (req 2). Colours are applied in
  // this fixed order as categories are created.
  var CATEGORY_COLORS = [
      '#648FFF', '#785EF0', '#DC267F', '#FE6100', '#FFB000',
      '#4BC17E', '#B00020', '#00D3FF', '#FFEBA1', '#000000'
  ];
  var MAX_CATEGORIES = CATEGORY_COLORS.length; // 10
  var categories = [];          // { id, name, colorIndex, visible }
  var nextCategoryId = 1;
  var defaultCategoryId = null; // the starting "General" category
  // Remembers a node's category when the edit menu opens so Cancel can revert.
  var editOriginalCategoryId = null;

  // ---- Persistence / project state -----------------------------------------
  // When true, mutation events are NOT reported to the host (used while a
  // project is being loaded/rebuilt so we don't trigger redundant auto-saves).
  var saveSuspended = false;
  // Tracks the force-directed layout settling so we can auto-save the FINAL
  // node positions once physics comes to rest (finished: false -> true).
  var layoutWasSettling = false;

  var that=this;

  init();
  createGraph();
  animate();

  function init() {
    // Three.js initialization
    renderer = new THREE.WebGLRenderer({alpha: true, antialias: true});
    renderer.setPixelRatio(window.devicePixelRatio);
    renderer.setSize(window.innerWidth, window.innerHeight);


    camera = new THREE.PerspectiveCamera(40, window.innerWidth/window.innerHeight, 1, 1000000);
    camera.position.z = 10000;

    controls = new THREE.TrackballControls(camera);

    controls.rotateSpeed = 0.5;
    controls.zoomSpeed = 0.8;
    controls.panSpeed = 0.3;

    controls.noZoom = false;
    controls.noPan = false;

    controls.staticMoving = false;
    controls.dynamicDampingFactor = 0.3;

    controls.keys = [ 65, 83, 68 ];

    controls.addEventListener('change', render);

    scene = new THREE.Scene();

    // Node geometry
    if(that.layout === "3d") {
      geometry = new THREE.SphereGeometry(30);
    } else {
      geometry = new THREE.BoxGeometry( 50, 50, 0 );
    }

    // Create node selection, if set
      object_selection = new THREE.ObjectSelection({
          domElement: renderer.domElement,
          selected: function(obj) {
              if(obj !== null) {
                  info_text.select = "Object " + obj.id;
              } else {
                  delete info_text.select;
              }
          },
          clicked: function(obj) {
              if(checking) return;      // node creation is disabled during checking
              var sourceNode = obj._graphNode;
              if(sourceNode && isNodeVisible(sourceNode)) { // ignore labels/edges/hidden
                  addNodeToGraph(sourceNode);
              }
          },
          rightClicked: function(obj) {
              var node = obj._graphNode;
              if(node && isNodeVisible(node)) showEditPopup(node);
          }
      });

      var _mouseDownX = 0, _mouseDownY = 0, _wasDragged = false;
      var DRAG_THRESHOLD = 5;

      renderer.domElement.addEventListener('mousedown', function(e) {
          _mouseDownX = e.clientX;
          _mouseDownY = e.clientY;
          _wasDragged = false;
      }, true);

      renderer.domElement.addEventListener('mousemove', function(e) {
          var dx = e.clientX - _mouseDownX;
          var dy = e.clientY - _mouseDownY;
          if (Math.sqrt(dx*dx + dy*dy) > DRAG_THRESHOLD) {
              _wasDragged = true;
          }
      }, true);

      renderer.domElement.addEventListener('click', function(e) {
          if (_wasDragged) e.stopImmediatePropagation();
      }, true);

      renderer.domElement.addEventListener('contextmenu', function(e) {
          e.preventDefault();
          if (_wasDragged) e.stopImmediatePropagation();
      }, true);



    document.body.appendChild( renderer.domElement );

    // Stats.js
    if(that.show_stats) {
      stats = new Stats();
      stats.domElement.style.position = 'absolute';
      stats.domElement.style.top = '0px';
      document.body.appendChild( stats.domElement );
    }

    // Create info box
    if(that.show_info) {
      var info = document.createElement("div");
      var id_attr = document.createAttribute("id");
      id_attr.nodeValue = "graph-info";
      info.setAttributeNode(id_attr);
      document.body.appendChild( info );
    }

      initCategories();
      createEditPopup();
      setupCheckingUI();
      setupCategoryUI();
  }


  /**
   *  Creates a graph with random nodes and edges.
   *  Number of nodes and edges can be set with
   *  numNodes and numEdges.
   */
  function createGraph() {
      var node = new GRAPHVIS.Node(0);
      node.data.title = "Start";
      graph.addNode(node);
      drawNode(node);
      registerNode(node);

      // Pin it to world center
      node.position.x = 0;
      node.position.y = 0;
      node.position.z = 0;
      node.data.draw_object.position.set(0, 0, 0);

      that.layout_options.width = that.layout_options.width || 2000;
      that.layout_options.height = that.layout_options.height || 2000;
      that.layout_options.iterations = that.layout_options.iterations || 100000;
      that.layout_options.layout = that.layout_options.layout || that.layout;
      graph.layout = new Layout.ForceDirected(graph, that.layout_options);
      graph.layout.init();
      info_text.nodes = "Nodes " + graph.nodes.length;
      info_text.edges = "Edges " + graph.edges.length;
      updateQueueUI();
      renderNodeTree();
  }

  /**
  *  Create a node object and add it to the scene by clicking a currently existing node.
  */
  function addNodeToGraph(sourceNode) {
      var newNode = instantiateNode();
      if(!newNode) return; // duplicate ID guard

      // Spawn it near the parent so the layout has a sensible starting point
      var jitter = 500;
      newNode.position.x = sourceNode.position.x + (Math.random() - 0.5) * jitter;
      newNode.position.y = sourceNode.position.y + (Math.random() - 0.5) * jitter;
      if(that.layout === "3d") {
          newNode.position.z = sourceNode.position.z + (Math.random() - 0.5) * jitter;
      }

      if(graph.addEdge(sourceNode, newNode)) {
          drawEdge(sourceNode, newNode);
      }

      registerNode(newNode);

      // Wake the layout back up so it repositions everyone
      relayout();

      info_text.nodes = "Nodes " + graph.nodes.length;
      info_text.edges  = "Edges " + graph.edges.length;

      updateQueueUI();
      renderNodeTree();
      // Auto-open the edit menu for every newly created node (req 4).
      showEditPopup(newNode);
  }

  /**
   *  Creates a bare GRAPHVIS node, draws it and returns it (without edges).
   *  Returns null if the id collides (shouldn't happen with the counter).
   */
  function instantiateNode() {
      var newNode = new GRAPHVIS.Node(nextNodeId++);
      newNode.data.title = "Node " + newNode.id;
      if(!graph.addNode(newNode)) return null;
      drawNode(newNode);
      return newNode;
  }

  /** Rebuilds the force-directed layout so positions re-settle. */
  function relayout() {
      graph.layout = new Layout.ForceDirected(graph, that.layout_options);
      graph.layout.init();
  }

  /**
   *  Create a node object and add it to the scene.
   */
  function drawNode(node) {
    // Every node belongs to exactly one category; default new ones to the
    // starting category if unassigned (req 2).
    if(node.data.categoryId === undefined || !getCategory(node.data.categoryId)) {
      node.data.categoryId = defaultCategoryId;
    }
    var visible = isNodeVisible(node);

    var draw_object = new THREE.Mesh( geometry, new THREE.MeshBasicMaterial( { color: categoryColor(node.data.categoryId), opacity: 0.8 } ) );
    var label_object;

    if(that.show_labels) {
      if(node.data.title !== undefined) {
        label_object = new THREE.Label(node.data.title, {fontFamily: that.label_font_family, fontSize: that.label_font_size});
      } else {
        label_object = new THREE.Label(node.id, {fontFamily: that.label_font_family, fontSize: that.label_font_size});
      }
      node.data.label_object = label_object;
      label_object._graphNode = node;
      label_object.visible = visible;
      scene.add( node.data.label_object );
    }

    var area = 5000;
    draw_object.position.x = Math.floor(Math.random() * (area + area + 1) - area);
    draw_object.position.y = Math.floor(Math.random() * (area + area + 1) - area);

    if(that.layout === "3d") {
      draw_object.position.z = Math.floor(Math.random() * (area + area + 1) - area);
    }

    node.data.draw_object = draw_object;
    draw_object._graphNode = node;
    draw_object.visible = visible;
    draw_object.currentHex = categoryColor(node.data.categoryId);
    node.position = draw_object.position;
    scene.add( node.data.draw_object );
  }


  /**
   *  Create an edge object (line) and add it to the scene.
   */
  function drawEdge(source, target) {
      var material = new THREE.LineBasicMaterial({ color: 0x606060 });

      var tmp_geo = new THREE.Geometry();
      tmp_geo.vertices.push(source.data.draw_object.position);
      tmp_geo.vertices.push(target.data.draw_object.position);

      var line = new THREE.LineSegments( tmp_geo, material );
      line.scale.x = line.scale.y = line.scale.z = 1;
      line.originalScale = 1;

      // NOTE: Deactivated frustumCulled, otherwise it will not draw all lines (even though
      // it looks like the lines are in the view frustum).
      line.frustumCulled = false;

      geometries.push(tmp_geo);
      edgeObjects.push({ source: source, target: target, line: line, geo: tmp_geo });

      // An edge is only visible when both of its endpoints are visible (req 3).
      line.visible = isNodeVisible(source) && isNodeVisible(target);

      scene.add( line );
  }


  function animate() {
    requestAnimationFrame( animate );
    var now = Date.now();
    var dt = now - lastFrameTime;
    lastFrameTime = now;
    stepTween(dt);
    controls.update();
    render();
    if(that.show_info) {
      printInfo();
    }
  }


  function render() {
    var i, length, node;

    // Generate layout if not finished (physics is frozen during checking, req 3)
    if(!graph.layout.finished && !physicsFrozen) {
      info_text.calc = "<span style='color: red'>Calculating layout...</span>";
      graph.layout.generate();
      layoutWasSettling = true;
    } else {
      info_text.calc = "";
      // The layout just came to rest: persist the FINAL positions once.
      if(layoutWasSettling) {
        layoutWasSettling = false;
        notifyChange();
      }
    }

    // Update position of lines (edges)
    for(i=0; i<geometries.length; i++) {
      geometries[i].verticesNeedUpdate = true;
    }



    // Show labels if set
    // It creates the labels when this options is set during visualization
    if(that.show_labels) {
        // Pass 1: min/max
        var minDist = Infinity, maxDist = -Infinity;
        for(i = 0; i < graph.nodes.length; i++) {
            node = graph.nodes[i];
            if(node.data.label_object && node.data.draw_object) {
                var d = camera.position.distanceTo(node.data.draw_object.position);
                if(d < minDist) minDist = d;
                if(d > maxDist) maxDist = d;
            }
        }
        var range = maxDist - minDist || 1;

        // Pass 2: position + billboard + color all in one
        length = graph.nodes.length;
        for(i = 0; i < length; i++) {
            node = graph.nodes[i];
            if(node.data.label_object !== undefined) {
                node.data.label_object.position.x = node.data.draw_object.position.x;
                node.data.label_object.position.y = node.data.draw_object.position.y - 100;
                node.data.label_object.position.z = node.data.draw_object.position.z;
                node.data.label_object.quaternion.copy(camera.quaternion);

                var dist = camera.position.distanceTo(node.data.draw_object.position);
                var t = (dist - minDist) / range;
                node.data.label_object.material.opacity = 1.0 - (t * 0.7);
                // Keep label visibility in sync with the node's category (req 3).
                node.data.label_object.visible = isNodeVisible(node);
            } else {
                var label_object;
                if (node.data.title !== undefined) {
                    label_object = new THREE.Label(node.data.title, {fontFamily: that.label_font_family, fontSize: that.label_font_size});
                } else {
                    label_object = new THREE.Label(node.id, {fontFamily: that.label_font_family, fontSize: that.label_font_size});
                }
                node.data.label_object = label_object;
                label_object.visible = isNodeVisible(node);
                scene.add(node.data.label_object);
                label_object._graphNode = node;
            }
        }
    } else {
      length = graph.nodes.length;
      for(i=0; i<length; i++) {
        node = graph.nodes[i];
        if(node.data.label_object !== undefined) {
          scene.remove( node.data.label_object );
          node.data.label_object = undefined;
        }
      }
    }


    // render selection
    object_selection.render(scene, camera);

    // update stats
    if(that.show_stats) {
      stats.update();
    }

    // render scene
    renderer.render( scene, camera );
  }

    function createEditPopup() {
        document.getElementById('edit-overlay').addEventListener('click', function(e) {
            if(e.target === this) closeEditPopup(false);
        });
        document.getElementById('edit-cancel').addEventListener('click', function() { closeEditPopup(false); });
        document.getElementById('edit-save').addEventListener('click', saveEditPopup);
        document.getElementById('edit-label').addEventListener('keydown', function(e) {
            if(e.key === 'Enter') saveEditPopup();
            if(e.key === 'Escape') closeEditPopup(false);
        });
        document.getElementById('edit-description').addEventListener('keydown', function(e) {
            if(e.key === 'Escape') closeEditPopup(false);
        });
        // Live colour preview when the category is changed in the dropdown (req 4).
        var catSel = document.getElementById('edit-category');
        if(catSel) {
            catSel.addEventListener('change', function() {
                if(editingNode && this.value !== '') {
                    assignCategory(editingNode, parseInt(this.value, 10));
                }
            });
        }
    }


    function showEditPopup(node) {
        editingNode = node;
        editOriginalCategoryId = node.data.categoryId; // so Cancel can revert (req 4)
        // Pause an in-progress checking session while editing (req 5). If a
        // connection question was on screen, remember to restore it on close.
        if(checking && checking.awaitingAnswer) {
            checking.awaitingAnswer = false;
            checking.resumeOverlay = true;
            hideConnectionOverlay();
        }
        document.getElementById('edit-label').value = node.data.title || node.id;
        document.getElementById('edit-description').value = node.data.description || '';
        populateCategoryDropdown(node.data.categoryId);
        document.getElementById('edit-overlay').style.display = 'flex';
        document.getElementById('edit-label').focus();
        document.getElementById('edit-label').select();
    }

    function closeEditPopup(commit) {
        // On Cancel/close (commit !== true) revert any live category preview (req 4).
        if(commit !== true && editingNode && editOriginalCategoryId !== null &&
           editingNode.data.categoryId !== editOriginalCategoryId) {
            assignCategory(editingNode, editOriginalCategoryId);
        }
        editingNode = null;
        editOriginalCategoryId = null;
        document.getElementById('edit-overlay').style.display = 'none';
        updateQueueUI();
        // Resume the checking session that was paused for editing (req 5).
        if(checking) {
            if(checking.pendingAdvance) {
                // The edited node is a freshly created connecting node — move on.
                checking.pendingAdvance = false;
                goToTarget(checking.index + 1);
            } else if(checking.resumeOverlay) {
                checking.resumeOverlay = false;
                showConnectionOverlay(checking.active, checking.targets[checking.index]);
            }
        }
    }

    function saveEditPopup() {
        if(!editingNode) return;
        var newLabel = document.getElementById('edit-label').value.trim() || String(editingNode.id);
        editingNode.data.description = document.getElementById('edit-description').value;
        // Persist the selected category (colour was already applied live, req 4).
        var sel = document.getElementById('edit-category');
        if(sel && sel.value !== '') assignCategory(editingNode, parseInt(sel.value, 10));
        updateNodeLabel(editingNode, newLabel);
        closeEditPopup(true);
    }

    function updateNodeLabel(node, newTitle) {
        if(node.data.label_object) {
            scene.remove(node.data.label_object);
            node.data.label_object = null;
        }

        node.data.title = newTitle;

        if(that.show_labels) {
            var label_object = new THREE.Label(newTitle, {fontFamily: that.label_font_family, fontSize: that.label_font_size});
            label_object._graphNode = node;
            label_object.visible = isNodeVisible(node);
            node.data.label_object = label_object;
            scene.add(label_object);
        }
        renderNodeTree();   // node title changed -> refresh the tree label
        notifyChange();     // title/description/category edits are persisted
    }

  /**
   *  Prints info from the attribute info_text.
   */
  function printInfo(text) {
    var str = '';
    for(var index in info_text) {
      if(str !== '' && info_text[index] !== '') {
        str += " - ";
      }
      str += info_text[index];
    }
    document.getElementById("graph-info").innerHTML = str;
  }

  // Generate random number
  function randomFromTo(from, to) {
    return Math.floor(Math.random() * (to - from + 1) + from);
  }

  // Stop layout calculation
  this.stop_calculating = function() {
    graph.layout.stop_calculating();
  };

  // ==========================================================================
  //  Persistence: serialize / load / clear / new project (added feature)
  // ==========================================================================

  /**
   *  Public hook the host page (index.html) sets to be notified whenever the
   *  graph changes, so it can debounce-save the active project. Default no-op.
   */
  this.onChange = null;

  function notifyChange() {
      if(saveSuspended) return;
      if(typeof that.onChange === 'function') {
          try { that.onChange(); } catch(e) { /* never let saving break the app */ }
      }
  }

  function round2(v) { return Math.round((+v || 0) * 100) / 100; }

  function maxId(arr) {
      var m = 0;
      arr.forEach(function(x) { if(x.id > m) m = x.id; });
      return m;
  }

  /**
   *  Serializes the entire current graph (categories, nodes, edges, check
   *  status, counters) into a plain, human-readable, JSON-friendly object.
   */
  function serializeState() {
      var cats = categories.map(function(c) {
          return {
              id: c.id,
              name: c.name,
              colorIndex: c.colorIndex,
              color: CATEGORY_COLORS[c.colorIndex] || CATEGORY_COLORS[0],
              visible: c.visible !== false,
              expanded: c.expanded !== false
          };
      });

      var nodeList = graph.nodes.map(function(n) {
          var pos = n.data.draw_object ? n.data.draw_object.position : (n.position || { x: 0, y: 0, z: 0 });
          var checked = [];
          if(n.data.checkedAgainst) {
              for(var k in n.data.checkedAgainst) {
                  if(n.data.checkedAgainst[k]) checked.push(isNaN(+k) ? k : +k);
              }
          }
          return {
              id: n.id,
              title: (n.data.title !== undefined) ? n.data.title : ("Node " + n.id),
              description: n.data.description || "",
              categoryId: (n.data.categoryId !== undefined && n.data.categoryId !== null) ? n.data.categoryId : defaultCategoryId,
              position: { x: round2(pos.x), y: round2(pos.y), z: round2(pos.z) },
              checkedAgainst: checked
          };
      });

      var edgeList = edgeObjects.map(function(e) {
          return { source: e.source.id, target: e.target.id };
      });

      return {
          counters: {
              nextNodeId: nextNodeId,
              nextCategoryId: nextCategoryId,
              defaultCategoryId: defaultCategoryId
          },
          categories: cats,
          nodes: nodeList,
          edges: edgeList
      };
  }

  /** Removes every node/label/edge from the scene and resets all collections. */
  function clearGraphState() {
      edgeObjects.forEach(function(e) {
          if(e.line) {
              scene.remove(e.line);
              if(e.line.geometry && e.line.geometry.dispose) e.line.geometry.dispose();
          }
      });
      graph.nodes.forEach(function(n) {
          if(n.data.draw_object) scene.remove(n.data.draw_object);
          if(n.data.label_object) scene.remove(n.data.label_object);
      });

      graph.nodes.length = 0;
      graph.nodeSet = {};
      graph.edges.length = 0;
      geometries.length = 0;
      edgeObjects.length = 0;
      allNodesEver.length = 0;
      queueOrder.length = 0;
      categories.length = 0;

      checking = null;
      editingNode = null;
      activeTween = null;
      physicsFrozen = false;

      var banner = document.getElementById('checking-banner');
      if(banner) banner.style.display = 'none';
      hideConnectionOverlay();
      var overlay = document.getElementById('edit-overlay');
      if(overlay) overlay.style.display = 'none';
  }

  /**
   *  Rebuilds the graph from a serialized state object (see serializeState).
   *  Positions are restored exactly and the layout is frozen so nothing drifts.
   */
  function loadState(data) {
      if(!data) return;
      saveSuspended = true;
      try {
          clearGraphState();

          // ---- categories ----
          if(Array.isArray(data.categories) && data.categories.length) {
              categories = data.categories.map(function(c, i) {
                  return {
                      id: c.id,
                      name: c.name || ('Category ' + (i + 1)),
                      colorIndex: (typeof c.colorIndex === 'number') ? c.colorIndex : i,
                      visible: c.visible !== false,
                      expanded: c.expanded !== false
                  };
              });
          } else {
              initCategories();
          }

          // ---- counters ----
          var counters = data.counters || {};
          defaultCategoryId = (counters.defaultCategoryId != null) ? counters.defaultCategoryId
                              : (categories[0] ? categories[0].id : null);
          if(!getCategory(defaultCategoryId) && categories[0]) defaultCategoryId = categories[0].id;
          nextCategoryId = counters.nextCategoryId || (maxId(categories) + 1);

          // ---- nodes (drawn first so edges can reference their positions) ----
          var maxNodeId = -1;
          (data.nodes || []).forEach(function(nd) {
              var node = new GRAPHVIS.Node(nd.id);
              node.data.title = (nd.title !== undefined) ? nd.title : ("Node " + nd.id);
              node.data.description = nd.description || "";
              node.data.categoryId = (nd.categoryId != null && getCategory(nd.categoryId)) ? nd.categoryId : defaultCategoryId;
              if(!graph.addNode(node)) return;
              drawNode(node);
              var p = nd.position || { x: 0, y: 0, z: 0 };
              node.data.draw_object.position.set(p.x || 0, p.y || 0, p.z || 0);
              registerNode(node);
              if(nd.id > maxNodeId) maxNodeId = nd.id;
          });

          // ---- restore check status once all nodes exist ----
          (data.nodes || []).forEach(function(nd) {
              var node = graph.nodeSet[nd.id];
              if(!node) return;
              node.data.checkedAgainst = {};
              (nd.checkedAgainst || []).forEach(function(otherId) {
                  node.data.checkedAgainst[otherId] = true;
              });
          });

          nextNodeId = counters.nextNodeId || (maxNodeId + 1);
          if(nextNodeId <= maxNodeId) nextNodeId = maxNodeId + 1;

          // ---- edges ----
          (data.edges || []).forEach(function(ed) {
              var s = graph.nodeSet[ed.source], t = graph.nodeSet[ed.target];
              if(s && t) {
                  if(graph.addEdge(s, t)) drawEdge(s, t);
              }
          });

          // Freeze the layout so the restored positions stay exactly as saved.
          relayout();
          if(graph.layout) graph.layout.finished = true;

          info_text.nodes = "Nodes " + graph.nodes.length;
          info_text.edges = "Edges " + graph.edges.length;

          applyVisibility();
          renderCategoryBar();
          renderNodeTree();
          updateQueueUI();
      } finally {
          saveSuspended = false;
      }
  }

  /** Resets to a brand-new project: one "Start" node and a single "General" category. */
  function newProject() {
      saveSuspended = true;
      try {
          clearGraphState();
          initCategories();
          nextNodeId = 9999;

          var node = new GRAPHVIS.Node(0);
          node.data.title = "Start";
          graph.addNode(node);
          drawNode(node);
          node.data.draw_object.position.set(0, 0, 0);
          registerNode(node);

          relayout();
          if(graph.layout) graph.layout.finished = true;

          info_text.nodes = "Nodes " + graph.nodes.length;
          info_text.edges = "Edges " + graph.edges.length;

          applyVisibility();
          renderCategoryBar();
          renderNodeTree();
          updateQueueUI();
      } finally {
          saveSuspended = false;
      }
  }

  // Public API for the checking workflow (also handy for scripting/automation).
  this.startChecking = function(node) { startChecking(node); };
  this.api = {
      addChildNode: function(parent) { addNodeToGraph(parent); },
      startChecking: function(node) { startChecking(node); },
      answerConnection: function(yes) { answerConnection(yes); },
      goToTarget: function(i) { goToTarget(i); },
      finishChecking: function() { finishChecking(); },
      closeEdit: function() { closeEditPopup(); },
      areConnected: function(a, b) { return areConnected(a, b); },
      getGraph: function() { return graph; },
      getChecking: function() { return checking; },
      getEdges: function() { return edgeObjects; },
      addCategory: function(name) { return addCategory(name); },
      toggleCategory: function(id) { var c = getCategory(id); if(c) toggleCategory(c); return c; },
      assignCategory: function(node, id) { assignCategory(node, id); },
      getCategories: function() { return categories; },
      isNodeVisible: function(node) { return isNodeVisible(node); },
      flyToNode: function(node, cb) { flyToNode(node, cb); },
      renderNodeTree: function() { renderNodeTree(); },
      // ---- project persistence (added: multi-project system) ----
      serializeProject: function() { return serializeState(); },
      loadProject: function(data) { loadState(data); },
      newProject: function() { newProject(); },
      getColors: function() { return CATEGORY_COLORS.slice(); }
  };

  // ==========================================================================
  //  Category system (node colours + visibility) - added feature
  // ==========================================================================

  /** Creates the starting "General" category (req: start with one default). */
  function initCategories() {
      categories = [];
      nextCategoryId = 1;
      var c = { id: nextCategoryId++, name: 'General', colorIndex: 0, visible: true, expanded: true };
      categories.push(c);
      defaultCategoryId = c.id;
  }

  function getCategory(id) {
      for(var i = 0; i < categories.length; i++) {
          if(categories[i].id === id) return categories[i];
      }
      return null;
  }

  /** Resolves the colour (hex int) for a node's category, with a safe fallback. */
  function categoryColor(id) {
      var cat = getCategory(id);
      var idx = cat ? cat.colorIndex : 0;
      var hex = CATEGORY_COLORS[idx] || CATEGORY_COLORS[0];
      return parseInt(hex.replace('#', '0x'), 16);
  }

  /** A node is visible when its category is visible (missing category => visible). */
  function isNodeVisible(node) {
      if(!node || !node.data) return true;
      var cat = getCategory(node.data.categoryId);
      if(!cat) return true;
      return cat.visible !== false;
  }

  /** Adds a new category if under the limit; colour follows creation order. */
  function addCategory(name) {
      if(categories.length >= MAX_CATEGORIES) return null;
      var c = {
          id: nextCategoryId++,
          name: name || ('Category ' + (categories.length + 1)),
          colorIndex: categories.length,
          visible: true,
          expanded: true
      };
      categories.push(c);
      notifyChange();
      return c;
  }

  /** Assigns a node to a category and refreshes its colour + visibility. */
  function assignCategory(node, catId) {
      if(!node || !node.data) return;
      if(!getCategory(catId)) return;
      node.data.categoryId = catId;
      applyNodeColor(node);
      applyVisibility();
      renderNodeTree();   // node moved to a different category branch
      notifyChange();
  }

  /** Updates a node's draw colour (and the hover-restore hex). */
  function applyNodeColor(node) {
      if(!node || !node.data || !node.data.draw_object) return;
      var hex = categoryColor(node.data.categoryId);
      node.data.draw_object.material.color.setHex(hex);
      node.data.draw_object.currentHex = hex;
  }

  /** Pushes category visibility onto every node, label and edge (visual only). */
  function applyVisibility() {
      graph.nodes.forEach(function(n) {
          var vis = isNodeVisible(n);
          if(n.data.draw_object) n.data.draw_object.visible = vis;
          if(n.data.label_object) n.data.label_object.visible = vis;
      });
      edgeObjects.forEach(function(eo) {
          if(eo && eo.line && eo.source && eo.target) {
              eo.line.visible = isNodeVisible(eo.source) && isNodeVisible(eo.target);
          }
      });
  }

  /** Toggles a category's visibility and refreshes UI (positions stay put). */
  function toggleCategory(cat) {
      if(!cat) return;
      cat.visible = (cat.visible === false);
      applyVisibility();
      renderCategoryBar();
      updateQueueUI();
      renderNodeTree();   // reflect the hidden/visible styling in the tree
      notifyChange();
  }

  /** Fills the edit-popup category <select>. */
  function populateCategoryDropdown(selectedId) {
      var sel = document.getElementById('edit-category');
      if(!sel) return;
      sel.innerHTML = '';
      categories.forEach(function(c) {
          var opt = document.createElement('option');
          opt.value = c.id;
          opt.textContent = c.name;
          if(c.id === selectedId) opt.selected = true;
          sel.appendChild(opt);
      });
  }

  /** Builds the bottom paint-swatch tab bar. */
  function renderCategoryBar() {
      var tabs = document.getElementById('category-tabs');
      if(!tabs) return;
      tabs.innerHTML = '';
      categories.forEach(function(c) {
          var tab = document.createElement('div');
          tab.className = 'cat-tab' + (c.visible === false ? ' cat-disabled' : '');
          tab.title = (c.visible === false ? 'Show "' : 'Hide "') + c.name + '" (right-click or double-click to rename)';

          var sw = document.createElement('span');
          sw.className = 'cat-color';
          sw.style.background = CATEGORY_COLORS[c.colorIndex] || CATEGORY_COLORS[0];
          tab.appendChild(sw);

          var nm = document.createElement('span');
          nm.className = 'cat-name';
          nm.textContent = c.name;
          tab.appendChild(nm);

          tab.addEventListener('click', function(e) {
              if(tab.getAttribute('data-editing') === '1') return;
              toggleCategory(c);
          });
          // double-click to rename (mirrors the project rename pattern)
          tab.addEventListener('dblclick', function(e) {
              e.stopPropagation();
              startCategoryRename(tab, nm, c);
          });
          // right-click to rename as well (doesn't toggle visibility)
          tab.addEventListener('contextmenu', function(e) {
              e.preventDefault();
              e.stopPropagation();
              startCategoryRename(tab, nm, c);
          });

          tabs.appendChild(tab);
      });

      var addBtn = document.getElementById('add-category-btn');
      if(addBtn) addBtn.style.display = (categories.length >= MAX_CATEGORIES) ? 'none' : '';
  }

  /** Inline rename of a category swatch tab. */
  function startCategoryRename(tab, nameSpan, cat) {
      tab.setAttribute('data-editing', '1');
      var input = document.createElement('input');
      input.type = 'text';
      input.className = 'cat-rename-input';
      input.value = cat.name;
      nameSpan.style.display = 'none';
      tab.appendChild(input);
      input.focus();
      input.select();

      function commit() {
          var v = input.value.trim();
          if(v) { cat.name = v; notifyChange(); }
          finish();
      }
      function finish() {
          tab.removeAttribute('data-editing');
          if(input.parentNode) input.parentNode.removeChild(input);
          nameSpan.style.display = '';
          renderCategoryBar();
          renderNodeTree();   // category name changed in the tree too
          // keep the edit-popup dropdown labels in sync if it's open
          var sel = document.getElementById('edit-category');
          if(sel && editingNode) populateCategoryDropdown(editingNode.data.categoryId);
      }
      input.addEventListener('click', function(e){ e.stopPropagation(); });
      input.addEventListener('keydown', function(e) {
          if(e.key === 'Enter') { e.preventDefault(); commit(); }
          else if(e.key === 'Escape') { e.preventDefault(); finish(); }
      });
      input.addEventListener('blur', commit);
  }

  /** Wires the "+ Category" button and renders the initial bar. */
  function setupCategoryUI() {
      var addBtn = document.getElementById('add-category-btn');
      if(addBtn) {
          addBtn.addEventListener('click', function() {
              var c = addCategory();
              if(!c) return;
              renderCategoryBar();
              // immediately let the user rename the freshly-created category
              var tabs = document.getElementById('category-tabs');
              if(tabs && tabs.lastChild) {
                  var tab = tabs.lastChild;
                  var nm = tab.querySelector('.cat-name');
                  if(nm) startCategoryRename(tab, nm, c);
              }
              renderNodeTree();
          });
      }
      renderCategoryBar();
      renderNodeTree();
  }

  // ==========================================================================
  //  Left-panel node tree (categories -> nodes) - added feature
  // ==========================================================================

  /**
   *  Smoothly glides the camera so the given node is framed, then runs the
   *  optional callback (used to open the edit popup once the camera arrives).
   */
  function flyToNode(node, onComplete) {
      if(!node || !node.data || !node.data.draw_object) {
          if(onComplete) onComplete();
          return;
      }
      // Don't fight an in-progress checking session (it owns the camera).
      if(checking) { if(onComplete) onComplete(); return; }

      var p = node.data.draw_object.position;
      var dist = 1600;                       // framing distance
      var camDest = { x: p.x, y: p.y + dist * 0.25, z: p.z + dist };
      var targetDest = { x: p.x, y: p.y, z: p.z };

      controls.enabled = false;              // take over the camera during the glide
      startTween([
          { vec: camera.position, to: camDest },
          { vec: controls.target, to: targetDest }
      ], 420, function() {
          controls.enabled = true;
          if(onComplete) onComplete();
      });
  }

  /** Returns the nodes that currently belong to a given category. */
  function nodesInCategory(catId) {
      return graph.nodes.filter(function(n) {
          var cid = (n.data && n.data.categoryId !== undefined) ? n.data.categoryId : defaultCategoryId;
          return cid === catId;
      });
  }

  /**
   *  Rebuilds the left-panel tree: each category is a collapsible row and its
   *  member nodes are listed underneath. Clicking a node flies the camera to it
   *  and opens its edit window. Called on every relevant mutation (req: dynamic).
   */
  function renderNodeTree() {
      var root = document.getElementById('node-tree');
      if(!root) return;
      root.innerHTML = '';

      categories.forEach(function(cat) {
          var members = nodesInCategory(cat.id);

          var li = document.createElement('li');
          li.className = 'tree-cat' + (cat.expanded ? ' expanded' : '');

          var rowEl = document.createElement('div');
          rowEl.className = 'tree-cat-row' + (cat.visible === false ? ' cat-hidden' : '');
          rowEl.title = cat.name;

          var arrow = document.createElement('span');
          arrow.className = 'tree-arrow';
          arrow.textContent = '\u25B6'; // ► (CSS rotates it when expanded)
          rowEl.appendChild(arrow);

          var color = document.createElement('span');
          color.className = 'tree-cat-color';
          color.style.background = CATEGORY_COLORS[cat.colorIndex] || CATEGORY_COLORS[0];
          rowEl.appendChild(color);

          var name = document.createElement('span');
          name.className = 'tree-cat-name';
          name.textContent = cat.name;
          rowEl.appendChild(name);

          var count = document.createElement('span');
          count.className = 'tree-cat-count';
          count.textContent = members.length;
          rowEl.appendChild(count);

          // Click the row to expand / collapse this category.
          rowEl.addEventListener('click', function() {
              cat.expanded = !cat.expanded;
              li.classList.toggle('expanded', cat.expanded);
              notifyChange();   // persist expand/collapse state
          });

          li.appendChild(rowEl);

          var nodeList = document.createElement('ul');
          nodeList.className = 'tree-nodes';

          if(members.length === 0) {
              var empty = document.createElement('li');
              empty.className = 'tree-empty';
              empty.textContent = 'No nodes';
              nodeList.appendChild(empty);
          } else {
              members.forEach(function(n) {
                  var item = document.createElement('li');
                  item.className = 'tree-node-item';
                  item.title = nodeName(n);

                  var dot = document.createElement('span');
                  dot.className = 'tree-node-dot';
                  dot.style.background = CATEGORY_COLORS[cat.colorIndex] || CATEGORY_COLORS[0];
                  item.appendChild(dot);

                  var nName = document.createElement('span');
                  nName.className = 'tree-node-name';
                  nName.textContent = nodeName(n);
                  item.appendChild(nName);

                  // Click a node title: fly the camera to it, then open its editor.
                  item.addEventListener('click', function(e) {
                      e.stopPropagation();
                      flyToNode(n, function() { showEditPopup(n); });
                  });

                  nodeList.appendChild(item);
              });
          }

          li.appendChild(nodeList);
          root.appendChild(li);
      });
  }

  // ==========================================================================
  //  Node tracking, checking-against mode and the queue UI (added features)
  // ==========================================================================

  /**
   *  Registers a node in the global registry and the checking queue. Every node
   *  gets a `checkedAgainst` map (ids it has been compared to) and a reference
   *  to the shared list of all nodes ever created (req 1).
   */
  function registerNode(node) {
      node.data.checkedAgainst = node.data.checkedAgainst || {};
      node.data.allNodes = allNodesEver; // shared list of all nodes ever created
      if(allNodesEver.indexOf(node) === -1) allNodesEver.push(node);
      if(queueOrder.indexOf(node) === -1) queueOrder.push(node);
  }

  // ---- small helpers -------------------------------------------------------

  function nodeExists(node) {
      return graph.nodeSet[node.id] !== undefined;
  }

  function otherExistingNodes(node) {
      // Only VISIBLE nodes participate in checking / queue (req: check against visible only).
      return graph.nodes.filter(function(n) { return n !== node && isNodeVisible(n); });
  }

  function checkedCount(node) {
      var c = 0;
      otherExistingNodes(node).forEach(function(n) {
          if(node.data.checkedAgainst[n.id]) c++;
      });
      return c;
  }

  function uncheckedTargets(node) {
      return otherExistingNodes(node).filter(function(n) {
          return !node.data.checkedAgainst[n.id];
      });
  }

  function needsChecking(node) {
      return uncheckedTargets(node).length > 0;
  }

  function markChecked(a, b) {
      a.data.checkedAgainst[b.id] = true;
      b.data.checkedAgainst[a.id] = true;
  }

  function removeFromArray(arr, item) {
      var idx = arr.indexOf(item);
      if(idx >= 0) arr.splice(idx, 1);
  }

  function nodeName(node) {
      return node.data.title || ("Node " + node.id);
  }

  function escapeHtml(str) {
      return String(str).replace(/[&<>"']/g, function(c) {
          return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
      });
  }

  // ---- edge helpers (req 7) ------------------------------------------------

  function areConnected(a, b) {
      return edgeObjects.some(function(e) {
          return (e.source === a && e.target === b) || (e.source === b && e.target === a);
      });
  }

  /** Removes the direct edge between a and b (line, geometry and graph data). */
  function removeDirectEdge(a, b) {
      for(var i = edgeObjects.length - 1; i >= 0; i--) {
          var e = edgeObjects[i];
          if((e.source === a && e.target === b) || (e.source === b && e.target === a)) {
              scene.remove(e.line);
              if(e.line.geometry && e.line.geometry.dispose) e.line.geometry.dispose();
              removeFromArray(geometries, e.geo);
              edgeObjects.splice(i, 1);
          }
      }
      // Remove from graph.edges (directed list)
      for(var j = graph.edges.length - 1; j >= 0; j--) {
          var ge = graph.edges[j];
          if((ge.source === a && ge.target === b) || (ge.source === b && ge.target === a)) {
              graph.edges.splice(j, 1);
          }
      }
      // Remove from each node's adjacency list
      removeFromArray(a.nodesTo, b);
      removeFromArray(b.nodesTo, a);
      removeFromArray(a.nodesFrom, b);
      removeFromArray(b.nodesFrom, a);
  }

  /**
   *  Creates a new node positioned between a and b and connects it to both.
   *  If a and b were already directly connected, that direct edge is removed so
   *  only the two new connections through the middle node remain (req 7).
   */
  function createConnectingNode(a, b) {
      var mid = instantiateNode();
      if(!mid) return null;

      mid.position.x = (a.position.x + b.position.x) / 2;
      mid.position.y = (a.position.y + b.position.y) / 2;
      mid.position.z = (a.position.z + b.position.z) / 2;

      // req 7: drop the pre-existing direct link between a and b
      if(areConnected(a, b)) removeDirectEdge(a, b);

      if(graph.addEdge(a, mid)) drawEdge(a, mid);
      if(graph.addEdge(mid, b)) drawEdge(mid, b);

      registerNode(mid);
      info_text.nodes = "Nodes " + graph.nodes.length;
      info_text.edges = "Edges " + graph.edges.length;
      renderNodeTree();
      return mid;
  }

  // ---- tween (quick camera / node travel transitions) ----------------------

  /**
   *  Tweens a set of {vec, to} pairs over `duration` ms, then calls onComplete.
   *  `vec` objects must expose mutable x/y/z (THREE.Vector3 works).
   */
  function startTween(items, duration, onComplete) {
      var from = items.map(function(it) { return { x: it.vec.x, y: it.vec.y, z: it.vec.z }; });
      activeTween = { items: items, from: from, duration: Math.max(1, duration), elapsed: 0, onComplete: onComplete };
  }

  function stepTween(dt) {
      if(!activeTween) return;
      activeTween.elapsed += dt;
      var t = Math.min(1, activeTween.elapsed / activeTween.duration);
      var e = t < 0.5 ? 2 * t * t : -1 + (4 - 2 * t) * t; // easeInOutQuad
      for(var i = 0; i < activeTween.items.length; i++) {
          var it = activeTween.items[i], f = activeTween.from[i], to = it.to;
          it.vec.x = f.x + (to.x - f.x) * e;
          it.vec.y = f.y + (to.y - f.y) * e;
          it.vec.z = f.z + (to.z - f.z) * e;
      }
      if(t >= 1) {
          var cb = activeTween.onComplete;
          activeTween = null;
          if(cb) cb();
      }
  }

  // ---- checking-against mode (req 3 & 6) -----------------------------------

  /** Starts checking `node` against every node it hasn't been checked against. */
  function startChecking(node) {
      if(checking) return;
      if(!nodeExists(node)) return;
      if(!isNodeVisible(node)) return;   // can't check a hidden node (req: visible only)
      var targets = uncheckedTargets(node);
      if(targets.length === 0) { updateQueueUI(); return; }

      physicsFrozen = true;          // freeze physics (req 3)
      controls.enabled = false;      // take over the camera

      checking = {
          active: node,
          targets: targets,
          index: 0,
          awaitingAnswer: false,
          pendingAdvance: false,
          resumeOverlay: false,
          savedActivePos: { x: node.position.x, y: node.position.y, z: node.position.z },
          savedCamPos: camera.position.clone(),
          savedTarget: controls.target.clone()
      };

      var banner = document.getElementById('checking-banner');
      if(banner) banner.style.display = 'block';
      updateQueueUI();
      goToTarget(0);
  }

  /** Moves the active node next to target #i and frames it with the camera. */
  function goToTarget(i) {
      if(!checking) return;
      hideConnectionOverlay();

      if(i < 0) i = 0;
      if(i >= checking.targets.length) { finishChecking(); return; }
      checking.index = i;

      var active = checking.active;
      var target = checking.targets[i];
      var spacing = 700;

      var destPos = {
          x: target.position.x + spacing,
          y: target.position.y + spacing * 0.35,
          z: target.position.z
      };
      var mid = {
          x: (destPos.x + target.position.x) / 2,
          y: (destPos.y + target.position.y) / 2,
          z: (destPos.z + target.position.z) / 2
      };
      var camDest = { x: mid.x, y: mid.y, z: mid.z + 2200 };

      // Quick transition (req: very fast camera movement)
      startTween([
          { vec: active.data.draw_object.position, to: destPos },
          { vec: camera.position, to: camDest },
          { vec: controls.target, to: mid }
      ], 240, function() {
          showConnectionOverlay(active, target);
      });
  }

  /** Records the answer for the current pair and advances accordingly. */
  function answerConnection(yes) {
      if(!checking || !checking.awaitingAnswer) return;
      checking.awaitingAnswer = false;
      hideConnectionOverlay();

      var active = checking.active;
      var target = checking.targets[checking.index];
      markChecked(active, target);
      notifyChange();   // "checked against" status changed -> persist it

      if(yes) {
          // Create a connecting node between the two and queue it (req 3).
          var mid = createConnectingNode(active, target);
          updateQueueUI();
          if(mid) {
              // Auto-open its edit menu; checking resumes when the menu closes (req 4 & 5).
              checking.pendingAdvance = true;
              showEditPopup(mid);
          } else {
              goToTarget(checking.index + 1);
          }
      } else {
          updateQueueUI();
          goToTarget(checking.index + 1); // No connection -> next node (req 3)
      }
  }

  /** Ends the session, restores positions/camera and unfreezes physics. */
  function finishChecking() {
      if(!checking) return;
      hideConnectionOverlay();
      var active = checking.active;
      var savedCam = checking.savedCamPos;
      var savedTarget = checking.savedTarget;

      // Return the travelling node to its original spot.
      active.data.draw_object.position.set(
          checking.savedActivePos.x, checking.savedActivePos.y, checking.savedActivePos.z
      );

      var banner = document.getElementById('checking-banner');
      if(banner) banner.style.display = 'none';
      checking = null;

      physicsFrozen = false;
      relayout();    // let everything re-settle, including new connecting nodes

      // Quickly glide the camera back, then return control to the user.
      startTween([
          { vec: camera.position, to: { x: savedCam.x, y: savedCam.y, z: savedCam.z } },
          { vec: controls.target, to: { x: savedTarget.x, y: savedTarget.y, z: savedTarget.z } }
      ], 240, function() {
          controls.enabled = true;
      });

      updateQueueUI();
  }

  // ---- connection overlay --------------------------------------------------

  function showConnectionOverlay(active, target) {
      if(!checking) return;
      checking.awaitingAnswer = true;
      var overlay = document.getElementById('connection-overlay');
      if(!overlay) return;
      document.getElementById('connection-pair').innerHTML =
          '<strong>' + escapeHtml(nodeName(active)) + '</strong> &harr; <strong>' +
          escapeHtml(nodeName(target)) + '</strong>';
      document.getElementById('connection-progress').textContent =
          'Node ' + (checking.index + 1) + ' of ' + checking.targets.length;
      overlay.style.display = 'block';
  }

  function hideConnectionOverlay() {
      var overlay = document.getElementById('connection-overlay');
      if(overlay) overlay.style.display = 'none';
  }

  // ---- queue panel UI (req 2) ----------------------------------------------

  function updateQueueUI() {
      var listEl = document.getElementById('queue-list');
      if(!listEl) return;

      var items = queueOrder.filter(function(n) {
          return nodeExists(n) && isNodeVisible(n) && needsChecking(n);
      });

      var countEl = document.getElementById('queue-count');
      if(countEl) countEl.textContent = items.length;

      // Overall progress across the whole graph (checked pairs / possible pairs).
      var totalPairs = 0, checkedPairs = 0;
      // Only count pairs between VISIBLE nodes (req: progress reflects visible only).
      var nodes = graph.nodes.filter(function(n) { return isNodeVisible(n); });
      for(var a = 0; a < nodes.length; a++) {
          for(var b = a + 1; b < nodes.length; b++) {
              totalPairs++;
              if(nodes[a].data.checkedAgainst && nodes[a].data.checkedAgainst[nodes[b].id]) checkedPairs++;
          }
      }
      var overallEl = document.getElementById('queue-overall');
      if(overallEl) overallEl.textContent = checkedPairs + '/' + totalPairs + ' checked';

      listEl.innerHTML = '';
      if(items.length === 0) {
          var empty = document.createElement('li');
          empty.className = 'queue-empty';
          empty.textContent = 'All nodes fully checked 🎉';
          listEl.appendChild(empty);
          return;
      }

      items.forEach(function(n) {
          var total = otherExistingNodes(n).length;
          var done = checkedCount(n);
          var li = document.createElement('li');
          li.className = 'queue-item';
          if(checking && checking.active === n) li.classList.add('q-active');
          li.innerHTML =
              '<span class="q-name">' + escapeHtml(nodeName(n)) + '</span>' +
              '<span class="q-prog">' + done + '/' + total + '</span>';
          li.title = checking ? 'Finish the current check first' :
                                'Check "' + nodeName(n) + '" against the remaining nodes';
          li.addEventListener('click', function() {
              if(!checking) startChecking(n);
          });
          listEl.appendChild(li);
      });
  }

  // ---- wiring (buttons, keyboard, collapse) --------------------------------

  function setupCheckingUI() {
      var yesBtn = document.getElementById('connection-yes');
      var noBtn = document.getElementById('connection-no');
      if(yesBtn) yesBtn.addEventListener('click', function() { answerConnection(true); });
      if(noBtn) noBtn.addEventListener('click', function() { answerConnection(false); });

      var stopBtn = document.getElementById('connection-stop');
      if(stopBtn) stopBtn.addEventListener('click', function() { finishChecking(); });

      var toggle = document.getElementById('queue-toggle');
      var panel = document.getElementById('queue-panel');
      if(toggle && panel) {
          toggle.addEventListener('click', function() {
              panel.classList.toggle('collapsed');
              toggle.textContent = panel.classList.contains('collapsed') ? '‹' : '›';
          });
      }

      // Keyboard shortcuts for the checking workflow (req 3 & 6).
      document.addEventListener('keydown', function(e) {
          // Don't hijack keys while the edit menu is open.
          var editOpen = document.getElementById('edit-overlay').style.display === 'flex';
          if(editOpen || !checking) return;

          if(e.key === 'y' || e.key === 'Y') {
              answerConnection(true);
          } else if(e.key === 'n' || e.key === 'N') {
              answerConnection(false);
          } else if(e.key === 'ArrowRight') {
              e.preventDefault();
              goToTarget(checking.index + 1); // skip forward
          } else if(e.key === 'ArrowLeft') {
              e.preventDefault();
              goToTarget(checking.index - 1); // step backward to revisit/edit
          } else if(e.key === 'Escape') {
              finishChecking();
          }
      });
  }
};
