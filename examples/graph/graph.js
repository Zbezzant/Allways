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
              if(sourceNode) {          // ignore clicks on labels/edges
                  addNodeToGraph(sourceNode);
              }
          },
          rightClicked: function(obj) {
              var node = obj._graphNode;
              if(node) showEditPopup(node);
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

      createEditPopup();
      setupCheckingUI();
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
    var draw_object = new THREE.Mesh( geometry, new THREE.MeshBasicMaterial( {  color: Math.random() * 0xe0e0e0, opacity: 0.8 } ) );
    var label_object;

    if(that.show_labels) {
      if(node.data.title !== undefined) {
        label_object = new THREE.Label(node.data.title, {fontFamily: that.label_font_family, fontSize: that.label_font_size});
      } else {
        label_object = new THREE.Label(node.id, {fontFamily: that.label_font_family, fontSize: that.label_font_size});
      }
      node.data.label_object = label_object;
      label_object._graphNode = node;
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
    } else {
      info_text.calc = "";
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
            } else {
                var label_object;
                if (node.data.title !== undefined) {
                    label_object = new THREE.Label(node.data.title, {fontFamily: that.label_font_family, fontSize: that.label_font_size});
                } else {
                    label_object = new THREE.Label(node.id, {fontFamily: that.label_font_family, fontSize: that.label_font_size});
                }
                node.data.label_object = label_object;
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
            if(e.target === this) closeEditPopup();
        });
        document.getElementById('edit-cancel').addEventListener('click', closeEditPopup);
        document.getElementById('edit-save').addEventListener('click', saveEditPopup);
        document.getElementById('edit-label').addEventListener('keydown', function(e) {
            if(e.key === 'Enter') saveEditPopup();
            if(e.key === 'Escape') closeEditPopup();
        });
        document.getElementById('edit-description').addEventListener('keydown', function(e) {
            if(e.key === 'Escape') closeEditPopup();
        });
    }


    function showEditPopup(node) {
        editingNode = node;
        // Pause an in-progress checking session while editing (req 5). If a
        // connection question was on screen, remember to restore it on close.
        if(checking && checking.awaitingAnswer) {
            checking.awaitingAnswer = false;
            checking.resumeOverlay = true;
            hideConnectionOverlay();
        }
        document.getElementById('edit-label').value = node.data.title || node.id;
        document.getElementById('edit-description').value = node.data.description || '';
        document.getElementById('edit-overlay').style.display = 'flex';
        document.getElementById('edit-label').focus();
        document.getElementById('edit-label').select();
    }

    function closeEditPopup() {
        editingNode = null;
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
        updateNodeLabel(editingNode, newLabel);
        closeEditPopup();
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
            node.data.label_object = label_object;
            scene.add(label_object);
        }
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
      getEdges: function() { return edgeObjects; }
  };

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
      return graph.nodes.filter(function(n) { return n !== node; });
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
          return nodeExists(n) && needsChecking(n);
      });

      var countEl = document.getElementById('queue-count');
      if(countEl) countEl.textContent = items.length;

      // Overall progress across the whole graph (checked pairs / possible pairs).
      var totalPairs = 0, checkedPairs = 0;
      var nodes = graph.nodes;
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
