"""Processing Algorithm 3: Sparse Origin-Destination Travel-Time Matrix."""

from __future__ import annotations

from qgis.core import (
    QgsFeature,
    QgsFields,
    QgsGeometry,
    QgsPointXY,
    QgsProcessingAlgorithm,
    QgsProcessingContext,
    QgsProcessingException,
    QgsProcessingFeedback,
    QgsProcessingParameterBoolean,
    QgsProcessingParameterFeatureSink,
    QgsProcessingParameterFeatureSource,
    QgsProcessingParameterField,
    QgsProcessingParameterNumber,
)

from ..engine import WkwadransError
from ..qt_compat import (
    make_field,
    param_number_double,
    source_type_any_vector,
    wkb_linestring,
    wkb_no_geometry,
)
from .common import (
    WGS84,
    add_network_source_parameters,
    extract_origin_points,
    make_transform,
    resolve_network_from_parameters,
)


class TravelTimeMatrixAlgorithm(QgsProcessingAlgorithm):
    ORIGINS = "ORIGINS"
    ORIGIN_ID_FIELD = "ORIGIN_ID_FIELD"
    DESTINATIONS = "DESTINATIONS"
    DEST_ID_FIELD = "DEST_ID_FIELD"
    OUTPUT = "OUTPUT"

    def name(self) -> str:
        return "travel_time_matrix"

    def displayName(self) -> str:
        return "Origin-Destination Travel-Time Matrix"

    def group(self) -> str:
        return "Accessibility"

    def groupId(self) -> str:
        return "accessibility"

    def shortHelpString(self) -> str:
        return (
            "Computes a sparse Origin-Destination street-network travel-time table (or optional "
            "desire-line LineString layer) for all origin-destination pairs reachable within `max_minutes`."
        )

    def createInstance(self) -> "TravelTimeMatrixAlgorithm":
        return TravelTimeMatrixAlgorithm()

    def initAlgorithm(self, config=None) -> None:
        add_network_source_parameters(self)
        self.addParameter(
            QgsProcessingParameterFeatureSource(
                self.ORIGINS,
                "Origins layer (points or polygons)",
                [source_type_any_vector()],
            )
        )
        self.addParameter(
            QgsProcessingParameterField(
                self.ORIGIN_ID_FIELD,
                "Origin ID field (optional, defaults to feature ID)",
                parentLayerParameterName=self.ORIGINS,
                optional=True,
            )
        )
        self.addParameter(
            QgsProcessingParameterFeatureSource(
                self.DESTINATIONS,
                "Destinations layer (points or polygons)",
                [source_type_any_vector()],
            )
        )
        self.addParameter(
            QgsProcessingParameterField(
                self.DEST_ID_FIELD,
                "Destination ID field (optional, defaults to feature ID)",
                parentLayerParameterName=self.DESTINATIONS,
                optional=True,
            )
        )
        self.addParameter(
            QgsProcessingParameterNumber(
                "MAX_MINUTES",
                "Maximum travel time (minutes)",
                type=param_number_double(),
                defaultValue=15.0,
                minValue=1.0,
                maxValue=120.0,
            )
        )
        self.addParameter(
            QgsProcessingParameterNumber(
                "MAX_SNAP_M",
                "Maximum snap distance (meters)",
                type=param_number_double(),
                defaultValue=250.0,
                minValue=10.0,
                maxValue=5000.0,
            )
        )
        self.addParameter(
            QgsProcessingParameterBoolean(
                "CREATE_DESIRE_LINES",
                "Create desire-line geometries (LineString instead of non-spatial table)",
                defaultValue=False,
            )
        )
        self.addParameter(
            QgsProcessingParameterFeatureSink(
                self.OUTPUT,
                "Travel-time matrix",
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
        o_src = self.parameterAsSource(parameters, self.ORIGINS, context)
        d_src = self.parameterAsSource(parameters, self.DESTINATIONS, context)
        if o_src is None or d_src is None:
            raise QgsProcessingException("Valid origins and destinations layers are required.")

        o_id_field = self.parameterAsString(parameters, self.ORIGIN_ID_FIELD, context)
        d_id_field = self.parameterAsString(parameters, self.DEST_ID_FIELD, context)
        max_minutes = self.parameterAsDouble(parameters, "MAX_MINUTES", context)
        max_snap_m = self.parameterAsDouble(parameters, "MAX_SNAP_M", context)
        desire_lines = self.parameterAsBoolean(parameters, "CREATE_DESIRE_LINES", context)

        o_coords, o_feats = extract_origin_points(o_src, context)
        d_coords, d_feats = extract_origin_points(d_src, context)
        if not o_feats or not d_feats:
            raise QgsProcessingException("Origins and destinations layers must each contain at least 1 feature.")

        o_ids = [
            str(f[o_id_field]) if (o_id_field and f.fields().indexOf(o_id_field) >= 0) else str(f.id())
            for f in o_feats
        ]
        d_ids = [
            str(f[d_id_field]) if (d_id_field and f.fields().indexOf(d_id_field) >= 0) else str(f.id())
            for f in d_feats
        ]

        def on_progress(done: int, n_tot: int) -> None:
            if n_tot > 0:
                feedback.setProgress(int(10 + 80 * (done / n_tot)))

        try:
            od = net.travel_time_matrix(
                o_coords,
                d_coords,
                mode=mode,
                max_minutes=max_minutes,
                max_snap_m=max_snap_m,
                progress_cb=on_progress,
                cancel_cb=feedback.isCanceled,
            )
        except WkwadransError as exc:
            raise QgsProcessingException(str(exc)) from exc

        feedback.pushInfo(f"Found {len(od.origin_idx):,} reachable origin-destination pairs within {max_minutes:g} min.")

        fields = QgsFields()
        fields.append(make_field("origin_id", "str"))
        fields.append(make_field("dest_id", "str"))
        fields.append(make_field("travel_time_s", "double"))
        fields.append(make_field("travel_time_min", "double"))

        out_wkb = wkb_linestring() if desire_lines else wkb_no_geometry()
        out_crs = o_src.sourceCrs() if desire_lines else WGS84
        to_out = make_transform(WGS84, out_crs, context) if desire_lines else None

        sink, dest_id = self.parameterAsSink(parameters, self.OUTPUT, context, fields, out_wkb, out_crs)
        if sink is None:
            raise QgsProcessingException("Failed to create output sink.")

        for i in range(len(od.origin_idx)):
            if feedback.isCanceled():
                break
            oi = od.origin_idx[i]
            di = od.dest_idx[i]
            t_s = float(od.travel_time_s[i])
            feat = QgsFeature(fields)
            if desire_lines:
                ol, oa = o_coords[oi]
                dl, da = d_coords[di]
                geom = QgsGeometry.fromPolylineXY([QgsPointXY(ol, oa), QgsPointXY(dl, da)])
                if to_out is not None:
                    geom.transform(to_out)
                feat.setGeometry(geom)
            feat.setAttributes([o_ids[oi], d_ids[di], round(t_s, 1), round(t_s / 60.0, 2)])
            sink.addFeature(feat)

        feedback.setProgress(100)
        return {self.OUTPUT: dest_id}
