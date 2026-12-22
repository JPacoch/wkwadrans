"""Processing Algorithm 4: Build Portable `.wkw` Street Network."""

from __future__ import annotations

from qgis.core import (
    QgsGeometry,
    QgsProcessingAlgorithm,
    QgsProcessingContext,
    QgsProcessingException,
    QgsProcessingFeedback,
    QgsProcessingOutputFile,
    QgsProcessingParameterBoolean,
    QgsProcessingParameterEnum,
    QgsProcessingParameterFeatureSource,
    QgsProcessingParameterField,
    QgsProcessingParameterFile,
    QgsProcessingParameterFileDestination,
    QgsProcessingParameterNumber,
    QgsProcessingParameterString,
)

from ..engine import POLISH_CITY_SLUGS, HybridNetwork, WkwadransError
from ..qt_compat import param_number_double, source_type_line, source_type_polygon
from .common import (
    POLISH_CITY_LABELS,
    WGS84,
    add_custom_poi_parameters,
    extract_custom_pois_from_source,
    extract_polylines_from_source,
    make_transform,
)


class BuildNetworkAlgorithm(QgsProcessingAlgorithm):
    OUTPUT_WKW = "OUTPUT_WKW"

    def name(self) -> str:
        return "build_network"

    def displayName(self) -> str:
        return "Build Portable Network (.wkw)"

    def group(self) -> str:
        return "Network Builder"

    def groupId(self) -> str:
        return "builder"

    def shortHelpString(self) -> str:
        return (
            "Builds and saves a portable `.wkw` street-network + POI archive compatible across "
            "QGIS, Python (`wkwadrans.load()`), R (`wk_load()`), and Rust (`wkwadrans-core`).\n\n"
            "Supports 5 input modes:\n"
            "1. Pre-built Polish city pack (10 cities)\n"
            "2. Any city/place name worldwide (Nominatim + Overpass)\n"
            "3. QGIS Polygon boundary layer (Overpass)\n"
            "4. Local OpenStreetMap `.osm.pbf` + Polygon boundary (requires Rust `wkwadrans` wheel)\n"
            "5. Custom QGIS LineString street layer (urban-planning scenario modeling)."
        )

    def createInstance(self) -> "BuildNetworkAlgorithm":
        return BuildNetworkAlgorithm()

    def initAlgorithm(self, config=None) -> None:
        self.addParameter(
            QgsProcessingParameterEnum(
                "SOURCE_TYPE",
                "Source type",
                options=[
                    "Pre-built Polish city (10 cities)",
                    "Place name worldwide (Nominatim + Overpass)",
                    "QGIS Polygon boundary layer (Overpass)",
                    "Local .osm.pbf + Polygon boundary (Rust accelerator)",
                    "Custom QGIS LineString street layer (scenario modeling)",
                ],
                defaultValue=1,
            )
        )
        self.addParameter(
            QgsProcessingParameterEnum(
                "POLISH_CITY",
                "Pre-built Polish city",
                options=POLISH_CITY_LABELS,
                defaultValue=0,
                optional=True,
            )
        )
        self.addParameter(
            QgsProcessingParameterString(
                "PLACE_NAME",
                "Place name worldwide (e.g. 'Torun, Poland' or 'Ghent, Belgium')",
                defaultValue="",
                optional=True,
            )
        )
        self.addParameter(
            QgsProcessingParameterFeatureSource(
                "BOUNDARY_LAYER",
                "Polygon boundary layer (any CRS)",
                [source_type_polygon()],
                optional=True,
            )
        )
        self.addParameter(
            QgsProcessingParameterFile(
                "PBF_FILE",
                "Local OpenStreetMap .osm.pbf file",
                fileFilter="OpenStreetMap PBF (*.osm.pbf *.pbf);;All files (*.*)",
                optional=True,
            )
        )
        self.addParameter(
            QgsProcessingParameterFeatureSource(
                "STREET_LAYER",
                "Custom LineString street layer (scenario modeling)",
                [source_type_line()],
                optional=True,
            )
        )
        self.addParameter(
            QgsProcessingParameterEnum(
                "MODES",
                "Travel modes to build",
                options=["Walk + Bike", "Walk only", "Bike only"],
                defaultValue=0,
            )
        )
        self.addParameter(
            QgsProcessingParameterBoolean(
                "INCLUDE_POIS",
                "Extract OpenStreetMap POIs and multi-entrance parks",
                defaultValue=True,
            )
        )
        self.addParameter(
            QgsProcessingParameterNumber(
                "BUFFER_M",
                "Routing halo buffer around boundary (meters; 0 = automatic)",
                type=param_number_double(),
                defaultValue=0.0,
                minValue=0.0,
                maxValue=10000.0,
            )
        )
        self.addParameter(
            QgsProcessingParameterField(
                "SPEED_FIELD",
                "Custom street speed field in km/h (optional)",
                parentLayerParameterName="STREET_LAYER",
                optional=True,
            )
        )
        self.addParameter(
            QgsProcessingParameterField(
                "ONEWAY_FIELD",
                "Custom street one-way field ('yes' / '-1', optional)",
                parentLayerParameterName="STREET_LAYER",
                optional=True,
            )
        )
        self.addParameter(
            QgsProcessingParameterBoolean(
                "PRUNE_ISLANDS",
                "Prune disconnected micro-islands (keep largest connected component)",
                defaultValue=True,
            )
        )
        add_custom_poi_parameters(self)
        self.addParameter(
            QgsProcessingParameterFileDestination(
                self.OUTPUT_WKW,
                "Output portable network archive (.wkw)",
                fileFilter="w kwadrans archive (*.wkw)",
            )
        )

    def _boundary_wgs84_bbox(
        self,
        source,
        context: QgsProcessingContext,
    ) -> tuple:
        ext = source.sourceExtent()
        if ext.isEmpty():
            raise QgsProcessingException("Boundary layer has an empty extent.")
        xf = make_transform(source.sourceCrs(), WGS84, context)
        geom = QgsGeometry.fromRect(ext)
        if xf is not None:
            geom.transform(xf)
        bb = geom.boundingBox()
        return (float(bb.xMinimum()), float(bb.yMinimum()), float(bb.xMaximum()), float(bb.yMaximum()))

    def processAlgorithm(
        self,
        parameters: dict,
        context: QgsProcessingContext,
        feedback: QgsProcessingFeedback,
    ) -> dict:
        src_type = self.parameterAsEnum(parameters, "SOURCE_TYPE", context)
        mode_choice = self.parameterAsEnum(parameters, "MODES", context)
        modes = ("walk", "bike") if mode_choice == 0 else (("walk",) if mode_choice == 1 else ("bike",))
        include_pois = self.parameterAsBoolean(parameters, "INCLUDE_POIS", context)
        buf_raw = self.parameterAsDouble(parameters, "BUFFER_M", context)
        buffer_m = buf_raw if buf_raw > 0.0 else None
        out_path = self.parameterAsFileOutput(parameters, self.OUTPUT_WKW, context)
        if not out_path.lower().endswith(".wkw"):
            out_path = out_path + ".wkw"

        feedback.setProgress(10)
        try:
            if src_type == 0:
                city_idx = self.parameterAsEnum(parameters, "POLISH_CITY", context)
                slug = POLISH_CITY_SLUGS[city_idx]
                feedback.pushInfo(f"Loading pre-built Polish city pack '{slug}'...")
                net = HybridNetwork.load_city(slug, modes=modes)
            elif src_type == 1:
                place = self.parameterAsString(parameters, "PLACE_NAME", context).strip()
                if not place:
                    raise QgsProcessingException("Enter a place name (e.g. 'Torun, Poland').")
                feedback.pushInfo(f"Building network for '{place}' via Nominatim + Overpass...")
                net = HybridNetwork.from_place(place, modes=modes, include_pois=include_pois, buffer_m=buffer_m)
            elif src_type == 2:
                bsrc = self.parameterAsSource(parameters, "BOUNDARY_LAYER", context)
                if bsrc is None:
                    raise QgsProcessingException("Select a Polygon boundary layer.")
                bbox = self._boundary_wgs84_bbox(bsrc, context)
                feedback.pushInfo(f"Downloading OSM data inside bbox {bbox} via Overpass...")
                net = HybridNetwork.from_bbox(
                    bbox,
                    modes=modes,
                    include_pois=include_pois,
                    buffer_m=buffer_m,
                    name=bsrc.sourceName(),
                )
            elif src_type == 3:
                bsrc = self.parameterAsSource(parameters, "BOUNDARY_LAYER", context)
                pbf = self.parameterAsFile(parameters, "PBF_FILE", context)
                if bsrc is None or not pbf:
                    raise QgsProcessingException("Select both a Polygon boundary layer and a local .osm.pbf file.")
                bbox = self._boundary_wgs84_bbox(bsrc, context)
                feedback.pushInfo(f"Parsing local PBF '{pbf}' inside bbox {bbox} with Rust core...")
                net = HybridNetwork.from_bbox(
                    bbox,
                    modes=modes,
                    include_pois=include_pois,
                    buffer_m=buffer_m,
                    pbf_path=pbf,
                    name=bsrc.sourceName(),
                )
            elif src_type == 4:
                ssrc = self.parameterAsSource(parameters, "STREET_LAYER", context)
                if ssrc is None:
                    raise QgsProcessingException("Select a LineString street layer.")
                mode = "bike" if mode_choice == 2 else "walk"
                default_kmh = 15.0 if mode == "bike" else 4.8
                speed_field = self.parameterAsString(parameters, "SPEED_FIELD", context)
                oneway_field = self.parameterAsString(parameters, "ONEWAY_FIELD", context)
                prune = self.parameterAsBoolean(parameters, "PRUNE_ISLANDS", context)
                polylines = extract_polylines_from_source(
                    ssrc,
                    context,
                    default_speed_kmh=default_kmh,
                    speed_field=speed_field,
                    oneway_field=oneway_field,
                )
                feedback.pushInfo(f"Building custom {mode} network from {len(polylines)} line features...")
                net = HybridNetwork.from_polylines(
                    polylines,
                    mode=mode,
                    prune_islands=prune,
                    name=ssrc.sourceName(),
                )
            else:
                raise QgsProcessingException(f"Unsupported source type: {src_type}")
        except WkwadransError as exc:
            raise QgsProcessingException(str(exc)) from exc

        feedback.setProgress(75)
        custom_poi_src = self.parameterAsSource(parameters, "CUSTOM_POIS", context)
        if custom_poi_src is not None:
            cat_name = self.parameterAsString(parameters, "CUSTOM_POI_CATEGORY", context).strip() or "custom_poi"
            entries = extract_custom_pois_from_source(custom_poi_src, context)
            added = net.attach_custom_pois(cat_name, entries, replace_category=True)
            feedback.pushInfo(f"Attached {added} custom POI access points under category '{cat_name}'.")

        saved = net.save(out_path)
        feedback.pushInfo(
            f"Saved portable network archive to '{saved}' "
            f"(engine={net.engine}, modes={','.join(net.modes)}, POIs={net.entity_count():,})."
        )
        feedback.setProgress(100)
        return {self.OUTPUT_WKW: str(saved)}
