"""Processing Algorithm 1: 15-Minute Reach & Multi-Ring Isochrones."""

from __future__ import annotations

from qgis.core import (
    QgsCoordinateReferenceSystem,
    QgsFeature,
    QgsFields,
    QgsGeometry,
    QgsPointXY,
    QgsProcessingAlgorithm,
    QgsProcessingContext,
    QgsProcessingException,
    QgsProcessingFeedback,
    QgsProcessingParameterBoolean,
    QgsProcessingParameterCrs,
    QgsProcessingParameterEnum,
    QgsProcessingParameterFeatureSink,
    QgsProcessingParameterNumber,
    QgsProcessingParameterPoint,
    QgsProcessingParameterString,
)

from ..engine import WkwadransError
from ..qt_compat import (
    make_field,
    param_number_double,
    utc_qdatetime_from_seconds,
    wkb_linestring,
    wkb_point,
    wkb_polygon,
)
from .common import (
    WGS84,
    add_custom_poi_parameters,
    add_network_source_parameters,
    attach_style_postprocessor,
    build_isochrone_geometries,
    make_transform,
    parse_minutes_list,
    resolve_network_from_parameters,
)


class ReachIsochronesAlgorithm(QgsProcessingAlgorithm):
    OUTPUT_EDGES = "OUTPUT_EDGES"
    OUTPUT_ISOCHRONES = "OUTPUT_ISOCHRONES"
    OUTPUT_POIS = "OUTPUT_POIS"
    OUTPUT_ORIGIN = "OUTPUT_ORIGIN"

    def name(self) -> str:
        return "reach_isochrones"

    def displayName(self) -> str:
        return "15-Minute Reach & Isochrones"

    def group(self) -> str:
        return "Accessibility"

    def groupId(self) -> str:
        return "accessibility"

    def shortHelpString(self) -> str:
        return (
            "Computes street-network reachability from a single origin point, generating:\n"
            "- Reachable street segments with exact frontier clipping and Temporal Controller timestamps\n"
            "- Multi-ring walking or cycling isochrones (network buffer or concave hull)\n"
            "- Entity-deduplicated POIs (large parks counted once at earliest entrance)\n"
            "- Snapped origin point with summary attributes.\n\n"
            "Works immediately out of the box using the built-in pure-Python WKWG engine and "
            "automatically accelerates when the `wkwadrans` Rust package is installed."
        )

    def createInstance(self) -> "ReachIsochronesAlgorithm":
        return ReachIsochronesAlgorithm()

    def initAlgorithm(self, config=None) -> None:
        add_network_source_parameters(self)
        self.addParameter(
            QgsProcessingParameterPoint(
                "ORIGIN",
                "Origin point (click map or enter lon,lat)",
                defaultValue="18.00028,53.12195 [EPSG:4326]",
            )
        )
        self.addParameter(
            QgsProcessingParameterString(
                "MINUTES",
                "Isochrone ring minutes (comma-separated)",
                defaultValue="5, 10, 15",
            )
        )
        self.addParameter(
            QgsProcessingParameterEnum(
                "ISO_METHOD",
                "Isochrone polygon method",
                options=["Network buffer (accurate along rivers/rail)", "Concave hull"],
                defaultValue=0,
            )
        )
        self.addParameter(
            QgsProcessingParameterNumber(
                "BUFFER_M",
                "Network buffer radius (meters)",
                type=param_number_double(),
                defaultValue=45.0,
                minValue=5.0,
                maxValue=500.0,
            )
        )
        self.addParameter(
            QgsProcessingParameterNumber(
                "MAX_SNAP_M",
                "Maximum snap distance to street network (meters)",
                type=param_number_double(),
                defaultValue=250.0,
                minValue=10.0,
                maxValue=5000.0,
            )
        )
        add_custom_poi_parameters(self)
        self.addParameter(
            QgsProcessingParameterCrs(
                "OUTPUT_CRS",
                "Output CRS (leave empty for EPSG:4326)",
                optional=True,
            )
        )
        self.addParameter(
            QgsProcessingParameterBoolean(
                "AUTO_STYLE",
                "Apply cartographic styling and Temporal Controller setup",
                defaultValue=True,
            )
        )
        self.addParameter(
            QgsProcessingParameterFeatureSink(
                self.OUTPUT_EDGES,
                "Reachable streets",
                optional=True,
                defaultValue="TEMPORARY_OUTPUT",
            )
        )
        self.addParameter(
            QgsProcessingParameterFeatureSink(
                self.OUTPUT_ISOCHRONES,
                "Isochrones",
                optional=True,
                defaultValue="TEMPORARY_OUTPUT",
            )
        )
        self.addParameter(
            QgsProcessingParameterFeatureSink(
                self.OUTPUT_POIS,
                "Reachable POIs",
                optional=True,
                defaultValue="TEMPORARY_OUTPUT",
            )
        )
        self.addParameter(
            QgsProcessingParameterFeatureSink(
                self.OUTPUT_ORIGIN,
                "Snapped origin",
                optional=True,
                defaultValue="TEMPORARY_OUTPUT",
            )
        )

    def processAlgorithm(
        self,
        parameters: dict,
        context: QgsProcessingContext,
        feedback: QgsProcessingFeedback,
    ) -> dict:
        net, mode = resolve_network_from_parameters(self, parameters, context, feedback)
        minutes_list = parse_minutes_list(self.parameterAsString(parameters, "MINUTES", context))
        max_minutes = max(minutes_list)
        iso_method = "buffer" if self.parameterAsEnum(parameters, "ISO_METHOD", context) == 0 else "concave"
        buffer_m = self.parameterAsDouble(parameters, "BUFFER_M", context)
        max_snap_m = self.parameterAsDouble(parameters, "MAX_SNAP_M", context)
        auto_style = self.parameterAsBoolean(parameters, "AUTO_STYLE", context)

        out_crs = self.parameterAsCrs(parameters, "OUTPUT_CRS", context)
        if not out_crs.isValid():
            out_crs = WGS84

        origin_pt = self.parameterAsPoint(parameters, "ORIGIN", context, WGS84)
        lon, lat = float(origin_pt.x()), float(origin_pt.y())

        feedback.setProgress(15)
        try:
            res = net.reach(lon, lat, mode=mode, minutes=max_minutes, max_snap_m=max_snap_m)
        except WkwadransError as exc:
            raise QgsProcessingException(str(exc)) from exc

        feedback.pushInfo(
            f"Reached {res.reached_km:.2f} km across {res.edge_count:,} segments and "
            f"{res.poi_count:,} unique POIs (snap: {res.snap_distance_m:.1f} m)."
        )
        feedback.setProgress(40)

        to_out = make_transform(WGS84, out_crs, context)
        end_dt = utc_qdatetime_from_seconds(max_minutes * 60.0)
        results: dict = {}

        # 1. Reachable street edges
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

        edges_sink, edges_id = self.parameterAsSink(
            parameters, self.OUTPUT_EDGES, context, edge_fields, wkb_linestring(), out_crs
        )
        if edges_sink is not None:
            for i in range(res.edge_count):
                if feedback.isCanceled():
                    break
                p1 = QgsPointXY(res.edge_from_lon[i], res.edge_from_lat[i])
                p2 = QgsPointXY(res.edge_to_lon[i], res.edge_to_lat[i])
                geom = QgsGeometry.fromPolylineXY([p1, p2])
                if to_out is not None:
                    geom.transform(to_out)
                ts = float(res.edge_t_start[i])
                te = float(res.edge_t_end[i])
                feat = QgsFeature(edge_fields)
                feat.setGeometry(geom)
                feat.setAttributes(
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
                edges_sink.addFeature(feat)
            results[self.OUTPUT_EDGES] = edges_id
            if auto_style:
                attach_style_postprocessor(context, edges_id, "edges", max_minutes=max_minutes, enable_temporal=True)

        feedback.setProgress(65)

        # 2. Multi-ring isochrones (largest ring first for clean stacked rendering)
        iso_fields = QgsFields()
        for f in (
            make_field("minutes", "double"),
            make_field("mode", "str"),
            make_field("method", "str"),
            make_field("area_km2", "double"),
            make_field("reached_km", "double"),
        ):
            iso_fields.append(f)

        iso_sink, iso_id = self.parameterAsSink(
            parameters, self.OUTPUT_ISOCHRONES, context, iso_fields, wkb_polygon(), out_crs
        )
        if iso_sink is not None:
            rings = build_isochrone_geometries(
                res,
                minutes_list,
                method=iso_method,
                buffer_m=buffer_m,
                output_crs=out_crs,
                context=context,
            )
            for mins, geom, area_km2, r_km in reversed(rings):
                feat = QgsFeature(iso_fields)
                feat.setGeometry(geom)
                feat.setAttributes([mins, mode, iso_method, round(area_km2, 4), round(r_km, 3)])
                iso_sink.addFeature(feat)
            results[self.OUTPUT_ISOCHRONES] = iso_id
            if auto_style:
                attach_style_postprocessor(context, iso_id, "isochrones")

        feedback.setProgress(82)

        # 3. Deduplicated POIs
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

        pois_sink, pois_id = self.parameterAsSink(
            parameters, self.OUTPUT_POIS, context, poi_fields, wkb_point(), out_crs
        )
        if pois_sink is not None:
            for poi in res.pois:
                geom = QgsGeometry.fromPointXY(QgsPointXY(poi.lon, poi.lat))
                if to_out is not None:
                    geom.transform(to_out)
                feat = QgsFeature(poi_fields)
                feat.setGeometry(geom)
                feat.setAttributes(
                    [
                        int(poi.entity_id),
                        poi.category,
                        poi.name,
                        round(float(poi.travel_time_s), 2),
                        round(float(poi.travel_time_s) / 60.0, 2),
                        utc_qdatetime_from_seconds(poi.travel_time_s),
                        end_dt,
                    ]
                )
                pois_sink.addFeature(feat)
            results[self.OUTPUT_POIS] = pois_id
            if auto_style:
                attach_style_postprocessor(context, pois_id, "pois", enable_temporal=True)

        # 4. Snapped origin summary point
        orig_fields = QgsFields()
        for f in (
            make_field("mode", "str"),
            make_field("max_minutes", "double"),
            make_field("snap_distance_m", "double"),
            make_field("reached_km", "double"),
            make_field("poi_count", "int"),
        ):
            orig_fields.append(f)

        orig_sink, orig_id = self.parameterAsSink(
            parameters, self.OUTPUT_ORIGIN, context, orig_fields, wkb_point(), out_crs
        )
        if orig_sink is not None:
            geom = QgsGeometry.fromPointXY(QgsPointXY(res.snapped_lon, res.snapped_lat))
            if to_out is not None:
                geom.transform(to_out)
            feat = QgsFeature(orig_fields)
            feat.setGeometry(geom)
            feat.setAttributes(
                [
                    mode,
                    max_minutes,
                    round(float(res.snap_distance_m), 2),
                    round(res.reached_km, 3),
                    res.poi_count,
                ]
            )
            orig_sink.addFeature(feat)
            results[self.OUTPUT_ORIGIN] = orig_id
            if auto_style:
                attach_style_postprocessor(context, orig_id, "origin")

        feedback.setProgress(100)
        return results
