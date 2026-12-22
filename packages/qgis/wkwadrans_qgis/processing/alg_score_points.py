"""Processing Algorithm 2: Batch Accessibility Scoring across any QGIS layer."""

from __future__ import annotations

import math

from qgis.core import (
    QgsFeature,
    QgsFields,
    QgsProcessingAlgorithm,
    QgsProcessingContext,
    QgsProcessingException,
    QgsProcessingFeedback,
    QgsProcessingParameterFeatureSink,
    QgsProcessingParameterFeatureSource,
    QgsProcessingParameterNumber,
    QgsProcessingParameterString,
)

from ..engine import WkwadransError
from ..qt_compat import make_field, param_number_double, source_type_any_vector
from .common import (
    add_custom_poi_parameters,
    add_network_source_parameters,
    extract_origin_points,
    resolve_network_from_parameters,
)


class ScorePointsAlgorithm(QgsProcessingAlgorithm):
    INPUT = "INPUT"
    OUTPUT = "OUTPUT"

    def name(self) -> str:
        return "score_points"

    def displayName(self) -> str:
        return "Batch Accessibility Scoring"

    def group(self) -> str:
        return "Accessibility"

    def groupId(self) -> str:
        return "accessibility"

    def shortHelpString(self) -> str:
        return (
            "Scores every feature in a QGIS Point or Polygon layer (buildings, parcels, census cells, "
            "H3 hexagons) in any CRS for 15-minute street-network accessibility.\n\n"
            "Appends reached network length (km), unique reachable POI counts, and nearest POI travel "
            "time (seconds) per category while preserving all original attributes, geometry, and CRS.\n\n"
            "Automatically uses multi-threaded Rust Rayon parallelism when `wkwadrans` is installed."
        )

    def createInstance(self) -> "ScorePointsAlgorithm":
        return ScorePointsAlgorithm()

    def initAlgorithm(self, config=None) -> None:
        add_network_source_parameters(self)
        self.addParameter(
            QgsProcessingParameterFeatureSource(
                self.INPUT,
                "Input origins layer (points or polygons in any CRS)",
                [source_type_any_vector()],
            )
        )
        self.addParameter(
            QgsProcessingParameterNumber(
                "MINUTES",
                "Travel-time budget (minutes)",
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
            QgsProcessingParameterString(
                "CATEGORIES",
                "POI categories to score (comma-separated, leave blank for all)",
                defaultValue="",
                optional=True,
            )
        )
        add_custom_poi_parameters(self)
        self.addParameter(
            QgsProcessingParameterFeatureSink(
                self.OUTPUT,
                "Scored accessibility layer",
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
        source = self.parameterAsSource(parameters, self.INPUT, context)
        if source is None:
            raise QgsProcessingException("Invalid input origins layer.")

        minutes = self.parameterAsDouble(parameters, "MINUTES", context)
        max_snap_m = self.parameterAsDouble(parameters, "MAX_SNAP_M", context)
        cats_raw = self.parameterAsString(parameters, "CATEGORIES", context).strip()
        cat_filter = [c.strip() for c in cats_raw.split(",") if c.strip()] if cats_raw else None

        origins_lonlat, feats = extract_origin_points(source, context)
        total = len(feats)
        if total == 0:
            raise QgsProcessingException("Input origins layer contains 0 features.")

        feedback.pushInfo(f"Scoring {total:,} features ({mode}, {minutes:g} min) using {net.engine.upper()} engine...")

        def on_progress(done: int, n_tot: int) -> None:
            if n_tot > 0:
                feedback.setProgress(int(10 + 80 * (done / n_tot)))

        try:
            scored = net.score_points(
                origins_lonlat,
                mode=mode,
                minutes=minutes,
                max_snap_m=max_snap_m,
                categories=cat_filter,
                progress_cb=on_progress,
                cancel_cb=feedback.isCanceled,
            )
        except WkwadransError as exc:
            raise QgsProcessingException(str(exc)) from exc

        mins_tag = f"{int(minutes)}" if float(minutes).is_integer() else f"{minutes:g}".replace(".", "_")
        prefix = f"{mode}_{mins_tag}m"

        out_fields = QgsFields(source.fields())
        out_fields.append(make_field(f"{prefix}_snapped", "bool"))
        out_fields.append(make_field(f"{prefix}_snap_m", "double"))
        out_fields.append(make_field(f"{prefix}_km", "double"))
        out_fields.append(make_field(f"{prefix}_cats", "int"))
        for cat in scored.categories:
            safe_cat = cat.replace(" ", "_").replace("-", "_")
            out_fields.append(make_field(f"{prefix}_{safe_cat}_n", "int"))
            out_fields.append(make_field(f"{prefix}_{safe_cat}_min_s", "double"))

        sink, dest_id = self.parameterAsSink(
            parameters, self.OUTPUT, context, out_fields, source.wkbType(), source.sourceCrs()
        )
        if sink is None:
            raise QgsProcessingException("Failed to create output layer.")

        for i, feat in enumerate(feats):
            if feedback.isCanceled():
                break
            out_feat = QgsFeature(out_fields)
            out_feat.setGeometry(feat.geometry())
            attrs = list(feat.attributes())
            snap_val = scored.snap_distance_m[i]
            attrs.extend(
                [
                    bool(scored.snapped[i]),
                    None if math.isnan(snap_val) else round(float(snap_val), 2),
                    round(float(scored.reached_km[i]), 3),
                    int(scored.categories_reached[i]),
                ]
            )
            row_counts = scored.counts[i]
            row_nearest = scored.nearest_s[i]
            for j in range(len(scored.categories)):
                ns = row_nearest[j]
                attrs.append(int(row_counts[j]))
                attrs.append(None if math.isnan(ns) else round(float(ns), 1))
            out_feat.setAttributes(attrs)
            sink.addFeature(out_feat)

        feedback.setProgress(100)
        return {self.OUTPUT: dest_id}
