const { ObjectId } = require("mongodb");
const { MongodbData } = require("../config/mongodb");

let FetchProductReviews = async (req, res) => {
  try {
    let db = await MongodbData();
    let collection = db.collection("Reviews");

    let { productId } = req.params;

    if (!ObjectId.isValid(productId)) {
      return res.status(400).send({
        success: false,
        message: "Invalid productId",
      });
    }

    let reviews = await collection
      .aggregate([
        {
          $match: {
            productId: new ObjectId(productId),
          },
        },
        {
          $sort: {
            createdAt: -1,
          },
        },
        {
          $lookup: {
            from: "users",
            localField: "userId",
            foreignField: "_id",
            as: "reviewer",
          },
        },
        {
          $unwind: {
            path: "$reviewer",
            preserveNullAndEmptyArrays: true,
          },
        },
        {
          $project: {
            productId: 1,
            rating: 1,
            title: 1,
            comment: 1,
            createdAt: 1,
            reviewer: {
              username: "$reviewer.username",
              profile: "$reviewer.profile",
            },
          },
        },
      ])
      .toArray();

    return res.status(200).send({
      success: true,
      data: reviews,
    });
  } catch (error) {
    console.error("Fetch product reviews failed:", error.message);

    return res.status(500).send({
      success: false,
      message: "Internal server error",
    });
  }
};

let CreateProductReview = async (req, res) => {
  try {
    let db = await MongodbData();
    let reviewCollection = db.collection("Reviews");
    let productCollection = db.collection("Products");

    let { productId } = req.params;
    let { rating, title, comment } = req.body;

    if (!productId || rating === undefined || rating === null ||
        typeof title !== "string" || typeof comment !== "string" ||
        !title.trim() || !comment.trim()) {
      return res.status(400).send({
        success: false,
        message: "All fields are required",
      });
    }

    if (!ObjectId.isValid(productId)) {
      return res.status(400).send({
        success: false,
        message: "Invalid productId",
      });
    }

    let numericRating = Number(rating);

    if (
      !Number.isInteger(numericRating) ||
      numericRating < 1 ||
      numericRating > 5
    ) {
      return res.status(400).send({
        success: false,
        message: "Rating must be from 1 to 5",
      });
    }

    const normalizedTitle = title.trim();
    const normalizedComment = comment.trim();
    if (normalizedTitle.length > 100 || normalizedComment.length > 1000) {
      return res.status(400).send({
        success: false,
        message: "Title must be 100 characters or fewer and comment 1000 characters or fewer.",
      });
    }

    let product = await productCollection.findOne({
      _id: new ObjectId(productId),
    });

    if (!product) {
      return res.status(404).send({
        success: false,
        message: "Product not found",
      });
    }

    const orderCollection = db.collection("Orders");
    const userId = new ObjectId(req.user._id);
    const purchasedProductId = new ObjectId(productId);
    const eligibleOrders = await orderCollection
      .find({
        userId,
        "items.productId": purchasedProductId,
      })
      .toArray();

    const normalizedStatus = (value) =>
      String(value || "").trim().toLowerCase();
    const deliveredStatuses = new Set(["delivered", "completed"]);
    const failedStatuses = new Set([
      "cancelled",
      "canceled",
      "failed",
      "unpaid",
      "refunded",
    ]);

    const eligibleOrder = eligibleOrders.find((order) => {
      const orderStatus = normalizedStatus(order.orderStatus);
      const paymentStatus = normalizedStatus(order.paymentStatus);
      const paymentMethod = normalizedStatus(order.paymentMethod);
      if (
        !deliveredStatuses.has(orderStatus) ||
        failedStatuses.has(orderStatus) ||
        failedStatuses.has(paymentStatus)
      ) {
        return false;
      }

      const purchasedItem = (order.items || []).find(
        (item) => String(item.productId) === String(purchasedProductId),
      );
      if (!purchasedItem) {
        return false;
      }

      if (paymentMethod === "cod") {
        return ["paid", "collected", "completed"].includes(
          paymentStatus,
        );
      }

      return paymentStatus === "paid";
    });

    if (!eligibleOrder) {
      return res.status(403).send({
        success: false,
        message:
          "You can only review delivered and eligible purchases of this product.",
      });
    }

    const existingReview = await reviewCollection.findOne({
      userId,
      productId: purchasedProductId,
    });
    if (existingReview) {
      return res.status(409).send({
        success: false,
        message: "You have already reviewed this product.",
      });
    }

    let review = {
      productId: new ObjectId(productId),
      productName: product.name,
      userId,
      eligibleOrderId: eligibleOrder._id,
      reviewerName: req.user.username,
      rating: numericRating,
      title: normalizedTitle,
      comment: normalizedComment,
      createdAt: new Date(),
    };

    let result;
    try {
      result = await reviewCollection.insertOne(review);
    } catch (error) {
      if (error?.code === 11000) {
        return res.status(409).send({
          success: false,
          message: "You have already reviewed this product.",
        });
      }
      throw error;
    }

    if (result.acknowledged) {
      return res.status(201).send({
        success: true,
        message: "Review submitted successfully",
        review: {
          ...review,
          _id: result.insertedId,
          reviewer: {
            username: req.user.username,
          },
        },
      });
    }

    return res.status(500).send({
      success: false,
      message: "Unable to submit review",
    });
  } catch (error) {
    console.error("Create product review failed:", error.message);

    return res.status(500).send({
      success: false,
      message: "Internal server error",
    });
  }
};

let FetchAllReviews = async (req, res) => {
  try {
    let db = await MongodbData();
    let collection = db.collection("Reviews");

    let reviews = await collection
      .aggregate([
        {
          $sort: {
            createdAt: -1,
          },
        },
        {
          $lookup: {
            from: "Products",
            localField: "productId",
            foreignField: "_id",
            as: "product",
          },
        },
        {
          $unwind: {
            path: "$product",
            preserveNullAndEmptyArrays: true,
          },
        },
        {
          $lookup: {
            from: "users",
            localField: "userId",
            foreignField: "_id",
            as: "reviewer",
          },
        },
        {
          $unwind: {
            path: "$reviewer",
            preserveNullAndEmptyArrays: true,
          },
        },
        {
          $project: {
            _id: 1,
            productId: 1,
            rating: 1,
            title: 1,
            comment: 1,
            createdAt: 1,
            productName: {
              $ifNull: ["$product.name", "$productName"],
            },
            reviewer: {
              username: "$reviewer.username",
              email: "$reviewer.email",
            },
          },
        },
      ])
      .toArray();

    return res.status(200).send({
      success: true,
      data: reviews,
    });
  } catch (error) {
    console.error("Fetch all reviews failed:", error.message);

    return res.status(500).send({
      success: false,
      message: "Internal server error",
    });
  }
};

let UpdateProductReview = async (req, res) => {
  try {
    const db = await MongodbData();
    const reviewCollection = db.collection("Reviews");
    const { reviewId } = req.params;
    const { rating, title, comment } = req.body;

    if (!ObjectId.isValid(reviewId)) {
      return res.status(400).send({
        success: false,
        message: "Invalid reviewId.",
      });
    }
    if (rating === undefined || typeof title !== "string" ||
        typeof comment !== "string") {
      return res.status(400).send({
        success: false,
        message: "Rating, title, and comment are required.",
      });
    }

    const numericRating = Number(rating);
    const normalizedTitle = title.trim();
    const normalizedComment = comment.trim();
    if (
      !Number.isInteger(numericRating) ||
      numericRating < 1 ||
      numericRating > 5
    ) {
      return res.status(400).send({
        success: false,
        message: "Rating must be from 1 to 5.",
      });
    }
    if (
      !normalizedTitle ||
      !normalizedComment ||
      normalizedTitle.length > 100 ||
      normalizedComment.length > 1000
    ) {
      return res.status(400).send({
        success: false,
        message:
          "Title and comment are required; title must be 100 characters or fewer and comment 1000 characters or fewer.",
      });
    }

    const reviewFilter =
      req.user.role === "admin"
        ? { _id: new ObjectId(reviewId) }
        : {
            _id: new ObjectId(reviewId),
            userId: new ObjectId(req.user._id),
          };
    const result = await reviewCollection.updateOne(
      reviewFilter,
      {
        $set: {
          rating: numericRating,
          title: normalizedTitle,
          comment: normalizedComment,
          updatedAt: new Date(),
        },
      },
    );
    if (result.matchedCount !== 1) {
      return res.status(404).send({
        success: false,
        message: "Review not found or access denied.",
      });
    }

    return res.status(200).send({
      success: true,
      message: "Review updated successfully.",
    });
  } catch (error) {
    console.error("Update product review failed:", error.message);
    return res.status(500).send({
      success: false,
      message: "Unable to update review.",
    });
  }
};

let DeleteProductReview = async (req, res) => {
  try {
    const db = await MongodbData();
    const reviewCollection = db.collection("Reviews");
    const { reviewId } = req.params;
    if (!ObjectId.isValid(reviewId)) {
      return res.status(400).send({
        success: false,
        message: "Invalid reviewId.",
      });
    }

    const reviewFilter =
      req.user.role === "admin"
        ? { _id: new ObjectId(reviewId) }
        : {
            _id: new ObjectId(reviewId),
            userId: new ObjectId(req.user._id),
          };
    const result = await reviewCollection.deleteOne(reviewFilter);
    if (result.deletedCount !== 1) {
      return res.status(404).send({
        success: false,
        message: "Review not found or access denied.",
      });
    }

    return res.status(200).send({
      success: true,
      message: "Review deleted successfully.",
    });
  } catch (error) {
    console.error("Delete product review failed:", error.message);
    return res.status(500).send({
      success: false,
      message: "Unable to delete review.",
    });
  }
};

module.exports = {
  FetchProductReviews,
  CreateProductReview,
  FetchAllReviews,
  UpdateProductReview,
  DeleteProductReview,
};