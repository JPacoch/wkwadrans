"""Interactive Click-on-Map QGIS Dock Panel for w kwadrans."""

from __future__ import annotations

from typing import Dict, Optional

from qgis.core import (
    Qgis,
    QgsCoordinateReferenceSystem,
    QgsCoordinateTransform,
    QgsFeature,
    QgsFields,
    QgsGeometry,
    QgsPointXY,
    QgsProject,
    QgsRectangle,
    QgsVectorLayer,
    QgsWkbTypes,
)
from qgis.PyQt.QtCore import Qt
from qgis.PyQt.QtWidgets import (
    QCheckBox,
    QComboBox,
    QDockWidget,
    QFileDialog,
    QFormLayout,
    QGroupBox,
    QHBoxLayout,
    QLabel,
    QLineEdit,
    QPushButton,
    QScrollArea,
    QStackedWidget,
    QVBoxLayout,
    QWidget,
)

from ..engine import (
    CATEGORY_META,
    POLISH_CITIES,
    POLISH_CITY_SLUGS,
    HybridNetwork,
    ReachResult,
    WkwadransError,
    has_rust_backend,
)
from ..processing.common import (
    POLISH_CITY_LABELS,
    WGS84,
    build_isochrone_geometries,
    extract_polylines_from_source,
    get_cached_network,
    make_transform,
    parse_minutes_list,
    put_cached_network,
)
from ..qt_compat import (
    geom_type_line,
    make_field,
    msg_level_warning,
    utc_qdatetime_from_seconds,
)
from .map_tool import WkwadransMapTool
from .styling import (
    style_edges_layer,
    style_isochrones_layer,
    style_origin_layer,
    style_pois_layer,
)


class WkwadransDockWidget(QDockWidget):
    """Non-intrusive dock panel for interactive 15-minute reach exploration in QGIS."""

    def __init__(self, iface, parent=None) -> None:
        super().__init__("w kwadrans - 15' Reach", parent)
        self.iface = iface
        self._map_tool = WkwadransMapTool(iface.mapCanvas())
        self._map_tool.pointSelected.connect(self._on_map_clicked)
        self._prev_tool = None
        self._active_net: Optional[HybridNetwork] = None
        self._layer_ids: Dict[str, str] = {}

        self._build_ui()

    def _build_ui(self) -> None:
        scroll = QScrollArea(self)
        scroll.setWidgetResizable(True)
        container = QWidget()
        root = QVBoxLayout(container)
        root.setSpacing(10)

        # Engine status badge
        rust_ok = has_rust_backend()
        engine_txt = (
            "Engine: Rust accelerator active (wkwadrans)"
            if rust_ok
            else "Engine: Built-in pure Python (optional 50x speedup: pip install --no-deps wkwadrans)"
        )
        self._engine_lbl = QLabel(engine_txt)
        self._engine_lbl.setWordWrap(True)
        self._engine_lbl.setStyleSheet(
            "font-size: 11px; padding: 6px 8px; border-radius: 4px; "
            + (
                "background: #E8F5E9; color: #1B5E20;"
                if rust_ok
                else "background: #EEF2FA; color: #1A3A7A;"
            )
        )
        root.addWidget(self._engine_lbl)

        # Network source group
        net_group = QGroupBox("1. Street Network")
        net_layout = QVBoxLayout(net_group)

        self._source_combo = QComboBox()
        self._source_combo.addItems(
            [
                "Pre-built Polish city (10 cities)",
                "Portable .wkw / .bin.gz file",
                "Place name worldwide (Overpass)",
                "Active QGIS LineString layer",
            ]
        )
        self._source_combo.currentIndexChanged.connect(self._on_source_changed)
        net_layout.addWidget(self._source_combo)

        self._source_stack = QStackedWidget()

        # Page 0: Polish cities
        p_city = QWidget()
        l_city = QHBoxLayout(p_city)
        l_city.setContentsMargins(0, 0, 0, 0)
        self._city_combo = QComboBox()
        self._city_combo.addItems(POLISH_CITY_LABELS)
        l_city.addWidget(self._city_combo)
        self._source_stack.addWidget(p_city)

        # Page 1: File picker
        p_file = QWidget()
        l_file = QHBoxLayout(p_file)
        l_file.setContentsMargins(0, 0, 0, 0)
        self._file_edit = QLineEdit()
        self._file_edit.setPlaceholderText("Select .wkw or .bin.gz file...")
        btn_browse = QPushButton("Browse...")
        btn_browse.clicked.connect(self._browse_file)
        l_file.addWidget(self._file_edit, 1)
        l_file.addWidget(btn_browse)
        self._source_stack.addWidget(p_file)

        # Page 2: Place name worldwide
        p_place = QWidget()
        l_place = QHBoxLayout(p_place)
        l_place.setContentsMargins(0, 0, 0, 0)
        self._place_edit = QLineEdit()
        self._place_edit.setPlaceholderText("e.g. Torun, Poland or Ghent, Belgium")
        l_place.addWidget(self._place_edit)
        self._source_stack.addWidget(p_place)

        # Page 3: Active QGIS street layer
        p_layer = QWidget()
        l_layer = QHBoxLayout(p_layer)
        l_layer.setContentsMargins(0, 0, 0, 0)
        lbl_layer = QLabel("Uses the currently selected LineString layer in the Layers panel.")
        lbl_layer.setWordWrap(True)
        l_layer.addWidget(lbl_layer)
        self._source_stack.addWidget(p_layer)

        net_layout.addWidget(self._source_stack)

        btn_row = QHBoxLayout()
        self._btn_load = QPushButton("Load Network")
        self._btn_load.clicked.connect(self._load_selected_network)
        self._btn_zoom = QPushButton("Zoom to Extent")
        self._btn_zoom.clicked.connect(self._zoom_to_network)
        self._btn_zoom.setEnabled(False)
        btn_row.addWidget(self._btn_load)
        btn_row.addWidget(self._btn_zoom)
        net_layout.addLayout(btn_row)

        self._net_status = QLabel("No network loaded yet.")
        self._net_status.setWordWrap(True)
        net_layout.addWidget(self._net_status)
        root.addWidget(net_group)

        # Reach parameters group
        opt_group = QGroupBox("2. Reach & Styling Options")
        form = QFormLayout(opt_group)

        self._mode_combo = QComboBox()
        self._mode_combo.addItems(["Walk (4.8 km/h)", "Bike (15 km/h)"])
        form.addRow("Travel mode:", self._mode_combo)

        self._minutes_edit = QLineEdit("5, 10, 15")
        form.addRow("Rings (min):", self._minutes_edit)

        self._iso_combo = QComboBox()
        self._iso_combo.addItems(["Network buffer (45 m)", "Concave hull"])
        form.addRow("Isochrones:", self._iso_combo)

        self._chk_temporal = QCheckBox("Enable Temporal Controller animation (00:00 -> 15:00)")
        self._chk_temporal.setChecked(True)
        form.addRow(self._chk_temporal)

        self._chk_reuse = QCheckBox("Update layers in place on each click")
        self._chk_reuse.setChecked(True)
        form.addRow(self._chk_reuse)
        root.addWidget(opt_group)

        # Click-on-Map trigger button
        self._btn_click = QPushButton("Click on Map to Compute Reach")
        self._btn_click.setCheckable(True)
        self._btn_click.setMinimumHeight(36)
        self._btn_click.setStyleSheet(
            "QPushButton { font-weight: bold; background: #1A59D4; color: white; border-radius: 5px; padding: 6px; }"
            "QPushButton:checked { background: #0F3B99; }"
        )
        self._btn_click.toggled.connect(self._toggle_map_tool)
        root.addWidget(self._btn_click)

        # Summary box
        sum_group = QGroupBox("3. Latest Result")
        sum_layout = QVBoxLayout(sum_group)
        self._summary_lbl = QLabel("Load a network (or click directly on the map to auto-load) and click any street.")
        self._summary_lbl.setWordWrap(True)
        sum_layout.addWidget(self._summary_lbl)
        root.addWidget(sum_group)

        root.addStretch(1)
        scroll.setWidget(container)
        self.setWidget(scroll)

    def _on_source_changed(self, idx: int) -> None:
        self._source_stack.setCurrentIndex(idx)

    def _browse_file(self) -> None:
        path, _ = QFileDialog.getOpenFileName(
            self,
            "Select w kwadrans network archive",
            "",
            "w kwadrans networks (*.wkw *.bin.gz *.bin);;All files (*.*)",
        )
        if path:
            self._file_edit.setText(path)

    def _current_mode(self) -> str:
        return "walk" if self._mode_combo.currentIndex() == 0 else "bike"

    def _load_selected_network(self) -> Optional[HybridNetwork]:
        src_idx = self._source_combo.currentIndex()
        mode = self._current_mode()
        try:
            if src_idx == 0:
                slug = POLISH_CITY_SLUGS[self._city_combo.currentIndex()]
                ckey = f"city:{slug}"
                net = get_cached_network(ckey)
                if net is None:
                    self._net_status.setText(f"Downloading / loading '{slug}'...")
                    net = HybridNetwork.load_city(slug)
                    put_cached_network(ckey, net)
            elif src_idx == 1:
                fpath = self._file_edit.text().strip()
                if not fpath:
                    raise WkwadransError("Select a .wkw or .bin.gz file first.")
                ckey = f"file:{fpath}"
                net = get_cached_network(ckey)
                if net is None:
                    net = HybridNetwork.load(fpath)
                    put_cached_network(ckey, net)
            elif src_idx == 2:
                place = self._place_edit.text().strip()
                if not place:
                    raise WkwadransError("Enter a place name first (e.g. 'Torun, Poland').")
                ckey = f"place:{place.lower()}:{mode}"
                net = get_cached_network(ckey)
                if net is None:
                    self._net_status.setText(f"Fetching OSM network for '{place}'...")
                    net = HybridNetwork.from_place(place, modes=(mode,))
                    put_cached_network(ckey, net)
            else:
                layer = self.iface.activeLayer()
                if (
                    layer is None
                    or not isinstance(layer, QgsVectorLayer)
                    or QgsWkbTypes.geometryType(layer.wkbType()) != geom_type_line()
                ):
                    raise WkwadransError("Select a LineString vector layer in the Layers panel.")
                default_kmh = 4.8 if mode == "walk" else 15.0
                polylines = extract_polylines_from_source(layer, None, default_speed_kmh=default_kmh)
                net = HybridNetwork.from_polylines(polylines, mode=mode, prune_islands=False, name=layer.name())
        except Exception as exc:
            self._net_status.setText(f"Error: {exc}")
            self.iface.messageBar().pushMessage("w kwadrans", str(exc), level=msg_level_warning(), duration=6)
            return None

        self._active_net = net
        self._btn_zoom.setEnabled(True)
        m_used = mode if mode in net.modes else net.modes[0]
        self._net_status.setText(
            f"Loaded '{net.name}' [{net.engine}] - "
            f"{net.node_count(m_used):,} nodes, {net.edge_count(m_used):,} edges, {net.entity_count():,} POIs."
        )
        return net

    def _zoom_to_network(self) -> None:
        if self._active_net is None:
            return
        w, s, e, n = self._active_net.bbox
        rect = QgsRectangle(w, s, e, n)
        canvas = self.iface.mapCanvas()
        dst_crs = canvas.mapSettings().destinationCrs()
        if dst_crs.isValid() and dst_crs != WGS84:
            xf = QgsCoordinateTransform(WGS84, dst_crs, QgsProject.instance().transformContext())
            rect = xf.transformBoundingBox(rect)
        canvas.setExtent(rect)
        canvas.refresh()

    def _toggle_map_tool(self, checked: bool) -> None:
        canvas = self.iface.mapCanvas()
        if checked:
            if self._active_net is None:
                net = self._load_selected_network()
                if net is None:
                    self._btn_click.setChecked(False)
                    return
                self._zoom_to_network()
            self._prev_tool = canvas.mapTool()
            canvas.setMapTool(self._map_tool)
            self._btn_click.setText("Click Anywhere on Map (Active - Click to Stop)")
        else:
            if canvas.mapTool() == self._map_tool and self._prev_tool is not None:
                canvas.setMapTool(self._prev_tool)
            self._btn_click.setText("Click on Map to Compute Reach")

    def deactivate_tool(self) -> None:
        if self._btn_click.isChecked():
            self._btn_click.setChecked(False)

    def _get_or_create_memory_layer(
        self,
        key: str,
        uri: str,
        title: str,
        fields: QgsFields,
    ) -> QgsVectorLayer:
        proj = QgsProject.instance()
        reuse = self._chk_reuse.isChecked()
        if reuse and key in self._layer_ids:
            existing = proj.mapLayer(self._layer_ids[key])
            if isinstance(existing, QgsVectorLayer):
                prov = existing.dataProvider()
                prov.truncate()
                return existing

        layer = QgsVectorLayer(uri, title, "memory")
        prov = layer.dataProvider()
        prov.addAttributes(list(fields))
        layer.updateFields()
        proj.addMapLayer(layer)
        self._layer_ids[key] = layer.id()
        return layer

    def _on_map_clicked(self, lon: float, lat: float) -> None:
        net = self._active_net or self._load_selected_network()
        if net is None:
            return
        mode = self._current_mode()
        if mode not in net.modes:
            mode = net.modes[0]
        try:
            minutes_list = parse_minutes_list(self._minutes_edit.text())
            max_minutes = max(minutes_list)
            res = net.reach(lon, lat, mode=mode, minutes=max_minutes)
        except Exception as exc:
            self.iface.messageBar().pushMessage("w kwadrans", str(exc), level=msg_level_warning(), duration=5)
            return

        self._render_reach_layers(res, minutes_list)
        self._update_summary(res, max_minutes)

    def _render_reach_layers(self, res: ReachResult, minutes_list) -> None:
        max_minutes = max(minutes_list)
        enable_temporal = self._chk_temporal.isChecked()
        iso_method = "buffer" if self._iso_combo.currentIndex() == 0 else "concave"
        end_dt = utc_qdatetime_from_seconds(max_minutes * 60.0)

        # 1. Isochrones
        iso_fields = QgsFields()
        for f in (
            make_field("minutes", "double"),
            make_field("mode", "str"),
            make_field("area_km2", "double"),
            make_field("reached_km", "double"),
        ):
            iso_fields.append(f)
        iso_layer = self._get_or_create_memory_layer(
            "isochrones", "Polygon?crs=EPSG:4326", "w kwadrans - Isochrones", iso_fields
        )
        rings = build_isochrone_geometries(res, minutes_list, method=iso_method, buffer_m=45.0, output_crs=WGS84)
        iso_feats = []
        for mins, geom, area_km2, r_km in reversed(rings):
            f = QgsFeature(iso_layer.fields())
            f.setGeometry(geom)
            f.setAttributes([mins, res.mode, round(area_km2, 4), round(r_km, 3)])
            iso_feats.append(f)
        iso_layer.dataProvider().addFeatures(iso_feats)
        iso_layer.updateExtents()
        style_isochrones_layer(iso_layer)

        # 2. Reachable streets
        edge_fields = QgsFields()
        for f in (
            make_field("t_start_s", "double"),
            make_field("t_end_s", "double"),
            make_field("t_min", "double"),
            make_field("road_class", "int"),
            make_field("length_m", "double"),
            make_field("t_start_dt", "datetime"),
            make_field("t_end_dt", "datetime"),
        ):
            edge_fields.append(f)
        edges_layer = self._get_or_create_memory_layer(
            "edges", "LineString?crs=EPSG:4326", "w kwadrans - Streets", edge_fields
        )
        edge_feats = []
        for i in range(res.edge_count):
            ts = float(res.edge_t_start[i])
            te = float(res.edge_t_end[i])
            f = QgsFeature(edges_layer.fields())
            f.setGeometry(
                QgsGeometry.fromPolylineXY(
                    [
                        QgsPointXY(res.edge_from_lon[i], res.edge_from_lat[i]),
                        QgsPointXY(res.edge_to_lon[i], res.edge_to_lat[i]),
                    ]
                )
            )
            f.setAttributes(
                [
                    round(ts, 2),
                    round(te, 2),
                    round(te / 60.0, 2),
                    int(res.edge_class[i]),
                    round(float(res.edge_length_m[i]), 2),
                    utc_qdatetime_from_seconds(ts),
                    end_dt,
                ]
            )
            edge_feats.append(f)
        edges_layer.dataProvider().addFeatures(edge_feats)
        edges_layer.updateExtents()
        style_edges_layer(edges_layer, max_minutes=max_minutes, enable_temporal=enable_temporal)

        # 3. POIs
        poi_fields = QgsFields()
        for f in (
            make_field("entity_id", "int"),
            make_field("category", "str"),
            make_field("name", "str"),
            make_field("travel_time_s", "double"),
            make_field("travel_time_min", "double"),
            make_field("t_hit_dt", "datetime"),
            make_field("t_end_dt", "datetime"),
        ):
            poi_fields.append(f)
        pois_layer = self._get_or_create_memory_layer(
            "pois", "Point?crs=EPSG:4326", "w kwadrans - POIs", poi_fields
        )
        poi_feats = []
        for p in res.pois:
            f = QgsFeature(pois_layer.fields())
            f.setGeometry(QgsGeometry.fromPointXY(QgsPointXY(p.lon, p.lat)))
            f.setAttributes(
                [
                    int(p.entity_id),
                    p.category,
                    p.name,
                    round(float(p.travel_time_s), 2),
                    round(float(p.travel_time_s) / 60.0, 2),
                    utc_qdatetime_from_seconds(p.travel_time_s),
                    end_dt,
                ]
            )
            poi_feats.append(f)
        pois_layer.dataProvider().addFeatures(poi_feats)
        pois_layer.updateExtents()
        style_pois_layer(pois_layer, enable_temporal=enable_temporal)

        # 4. Origin marker
        orig_fields = QgsFields()
        for f in (
            make_field("mode", "str"),
            make_field("max_minutes", "double"),
            make_field("snap_distance_m", "double"),
            make_field("reached_km", "double"),
            make_field("poi_count", "int"),
        ):
            orig_fields.append(f)
        orig_layer = self._get_or_create_memory_layer(
            "origin", "Point?crs=EPSG:4326", "w kwadrans - Origin", orig_fields
        )
        of = QgsFeature(orig_layer.fields())
        of.setGeometry(QgsGeometry.fromPointXY(QgsPointXY(res.snapped_lon, res.snapped_lat)))
        of.setAttributes([res.mode, max_minutes, round(res.snap_distance_m, 2), round(res.reached_km, 3), res.poi_count])
        orig_layer.dataProvider().addFeatures([of])
        orig_layer.updateExtents()
        style_origin_layer(orig_layer)

        self.iface.mapCanvas().refresh()

    def _update_summary(self, res: ReachResult, max_minutes: float) -> None:
        lines = [
            f"<b>{res.mode.title()} ({max_minutes:g} min)</b> from ({res.snapped_lon:.5f}, {res.snapped_lat:.5f})",
            f"Reached network: <b>{res.reached_km:.2f} km</b> ({res.edge_count:,} segments, snap {res.snap_distance_m:.0f} m)",
            f"Unique POIs reached: <b>{res.poi_count:,}</b>",
            "",
        ]
        ordered = [c for c in CATEGORY_META if c in res.category_counts] + [
            c for c in res.category_counts if c not in CATEGORY_META
        ]
        for cat in ordered:
            label, hex_col = CATEGORY_META.get(cat, (cat, "#1A59D4"))
            cnt = res.category_counts[cat]
            lines.append(f'<span style="color:{hex_col};">●</span> {label}: <b>{cnt}</b>')
        self._summary_lbl.setText("<br>".join(lines))
